import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, IsNull, Repository } from 'typeorm';
import { AuditLog, DeliveryTaskEvent, EARNING_STATUSES, EarningBasis, EarningStatus, Hub, HubOpsSettings, RiderEarning, Setting, User } from '../database/entities';
import type { Locale } from '../common/locale';
import { str } from '../common/validate';
import { fixed2, toCsv } from '../finance/finance.util';
import { DEFAULT_HUB_OPS } from '../logistics/hub-ops-rules';
import { tierAllows } from '../logistics/tiers';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeEmitter } from '../realtime/realtime-emitter';
import { AUDIT_ROLES } from '../common/role-groups';
import { TraceService } from '../trace/trace.service';
import { earningsCsvRows } from './incentives-csv';
import { DEFAULT_PERIOD, amountOf, codesOf, creditsOf, dayOf, effectiveRate, periodOf } from './incentive-rules';

/** Admin roles that approve, pay and void: the super admin and finance. */
export const PAY_ADMINS = ['admin', 'admin_finance'];
/** Rooms that hear `riderPay:updated`. */
export const PAY_ROOMS = [...PAY_ADMINS];

export const PAY_PAGE_DEFAULT = 50;
export const PAY_PAGE_MAX = 200;
/** One bulk action touches at most this many lines. */
export const PAY_BATCH_MAX = 2000;
export const PAY_EXPORT_MAX = 20_000;

const HALF_DAY = 12 * 3_600_000;

/** Who asks, as the pay screens see them (the socket's role plus the warehouse and tier from the database). */
export interface PayViewer {
  id: string;
  role: string;
  name: string;
  hubId?: string | null;
  tier?: string | null;
}

/** The incentive configuration in force (platform settings). */
export interface IncentiveConfig {
  enabled: boolean;
  pickupUsd: number;
  deliveryUsd: number;
  period: 'weekly';
}

/** Counts and money of a set of earning lines (voided lines are left out). */
export interface Totals {
  pickups: number;
  deliveries: number;
  parcels: number;
  /** Everything earned: pending + approved + paid. */
  amountUsd: number;
  pendingUsd: number;
  approvedUsd: number;
  /** Locked in a mobile-money payout that pawaPay has not settled yet. */
  sendingUsd: number;
  paidUsd: number;
  lines: number;
}

const emptyTotals = (): Totals => ({ pickups: 0, deliveries: 0, parcels: 0, amountUsd: 0, pendingUsd: 0, approvedUsd: 0, sendingUsd: 0, paidUsd: 0, lines: 0 });
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function addTo(t: Totals, e: { basis: string; status: string; parcels: number; amountUsd: number; lines?: number }): void {
  if (e.status === 'voided') return;
  t.parcels += e.parcels;
  if (e.basis === 'pickup') t.pickups += e.parcels;
  else t.deliveries += e.parcels;
  t.amountUsd = r2(t.amountUsd + e.amountUsd);
  if (e.status === 'pending') t.pendingUsd = r2(t.pendingUsd + e.amountUsd);
  else if (e.status === 'approved') t.approvedUsd = r2(t.approvedUsd + e.amountUsd);
  else if (e.status === 'sending') t.sendingUsd = r2(t.sendingUsd + e.amountUsd);
  else if (e.status === 'paid') t.paidUsd = r2(t.paidUsd + e.amountUsd);
  t.lines += e.lines ?? 1;
}

/** The pay period a date belongs to, named by the UTC date of its start plus 12 hours (the Monday, whatever the warehouse's zone). */
export const periodKey = (start: Date): string => new Date(start.getTime() + HALF_DAY).toISOString().slice(0, 10);

/** The `periodStart` instants of one period key (warehouses in different zones start the same Monday at different instants). */
const keyRange = (key: string): { from: Date; to: Date } => {
  const mid = Date.parse(`${key}T00:00:00.000Z`);
  return { from: new Date(mid - HALF_DAY), to: new Date(mid + HALF_DAY) };
};

export interface EarningLine {
  id: string;
  riderId: string;
  riderName?: string;
  hubId: string | null;
  orderReference: string;
  kind: string;
  basis: EarningBasis;
  parcels: number;
  rateUsd: number;
  amountUsd: number;
  status: EarningStatus;
  earnedAt: Date;
  periodStart: Date;
  paidAt: Date | null;
  paidRef: string | null;
  voidReason: string | null;
  /** On a negative adjustment line: the paid line whose delivery was reversed. */
  adjustsId: string | null;
  /** On an adjustment line: why (the delivery was reversed). */
  adjustReason: string | null;
  /** The mobile-money payout the line is locked into / was paid by. */
  payoutId: string | null;
  /** Why the last mobile-money payout of the line failed. */
  payoutNote: string | null;
}

const lineOf = (e: RiderEarning, riderName?: string): EarningLine => ({
  id: e.id,
  riderId: e.riderId,
  ...(riderName !== undefined ? { riderName } : {}),
  hubId: e.hubId ?? null,
  orderReference: e.orderReference,
  kind: e.kind,
  basis: e.basis,
  parcels: e.parcels,
  rateUsd: e.rateUsd,
  amountUsd: e.amountUsd,
  status: e.status,
  earnedAt: e.earnedAt,
  periodStart: e.periodStart,
  paidAt: e.paidAt ?? null,
  paidRef: e.paidRef ?? null,
  voidReason: e.voidReason ?? null,
  adjustsId: e.adjustsId ?? null,
  adjustReason: e.adjustReason ?? null,
  payoutId: e.payoutId ?? null,
  payoutNote: e.payoutNote ?? null,
});

const cursorOf = (e: Pick<RiderEarning, 'earnedAt' | 'id'>): string => Buffer.from(`${new Date(e.earnedAt).getTime()}|${e.id}`).toString('base64url');
function readCursor(raw: unknown): { at: Date; id: string } | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const [ms, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
    const at = new Date(Number(ms));
    return id && Number.isFinite(at.getTime()) ? { at, id } : null;
  } catch {
    return null;
  }
}

/** What the pay screens may send to `riderPay:list`. */
export interface PayQuery {
  period?: unknown;
  riderId?: unknown;
  hubId?: unknown;
  status?: unknown;
  cursor?: unknown;
  limit?: unknown;
}

/** A rider's own view of their incentive earnings (`rider:earnings`). */
export interface RiderEarningsView {
  enabled: boolean;
  period: { key: string; start: Date; end: Date };
  today: Totals;
  week: Totals;
  periodTotals: Totals;
  lines: EarningLine[];
  nextCursor: string | null;
}

/**
 * The per-parcel incentives (R6 / T2): credits earned from the trace ledger, and the finance side that approves, pays and voids them.
 *
 * The ONE hook is {@link onEvent}, registered on `TraceService.onRecorded`: every row the ledger writes passes through it, so no
 * call site knows about incentives. It is best effort and never throws, and credits are serialised so the same box on two sibling
 * orders cannot be counted twice by two racing transitions. Rules: `incentive-rules.ts`; contract: `docs/contracts/rider-incentives.md`.
 */
@Injectable()
export class IncentivesService implements OnModuleInit {
  private readonly logger = new Logger(IncentivesService.name);
  private chain: Promise<unknown> = Promise.resolve();
  private muted = false;

  constructor(
    @InjectRepository(RiderEarning) private readonly earnings: Repository<RiderEarning>,
    @InjectRepository(Setting) private readonly settings: Repository<Setting>,
    @InjectRepository(HubOpsSettings) private readonly hubOps: Repository<HubOpsSettings>,
    @InjectRepository(Hub) private readonly hubs: Repository<Hub>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(AuditLog) private readonly audits: Repository<AuditLog>,
    private readonly trace: TraceService,
    private readonly notifications: NotificationsService,
    private readonly emitter: RealtimeEmitter,
  ) {}

  onModuleInit(): void {
    this.trace.onRecorded((row) => this.onEvent(row));
  }

  // ───────────────────────── configuration ─────────────────────────

  /** The platform settings: the switch, the two rates and the period. A rate that was never stored is 0. */
  async config(): Promise<IncentiveConfig> {
    const rows = await this.settings.find({ where: { key: In(['riderIncentivesEnabled', 'riderRatePickupUsd', 'riderRateDeliveryUsd', 'riderIncentivePeriod']) } });
    const get = (k: string) => rows.find((r) => r.key === k)?.value;
    const n = (v: string | undefined) => (v !== undefined && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
    return { enabled: get('riderIncentivesEnabled') === 'true', pickupUsd: n(get('riderRatePickupUsd')), deliveryUsd: n(get('riderRateDeliveryUsd')), period: DEFAULT_PERIOD };
  }

  /** The rate that applies at a warehouse: its own override when set, else the platform rate. */
  async rateFor(hubId: string | null, basis: EarningBasis, cfg?: IncentiveConfig): Promise<number> {
    const c = cfg ?? (await this.config());
    const hub = hubId ? await this.hubOps.findOne({ where: { hubId } }) : null;
    return effectiveRate(basis === 'pickup' ? hub?.ratePickupUsd : hub?.rateDeliveryUsd, basis === 'pickup' ? c.pickupUsd : c.deliveryUsd);
  }

  private async zoneOf(hubId: string | null): Promise<string> {
    if (!hubId) return 'UTC';
    const row = await this.hubOps.findOne({ where: { hubId }, select: { hubId: true, timezone: true } });
    return row?.timezone ?? DEFAULT_HUB_OPS.timezone;
  }

  // ───────────────────────── crediting (the hook) ─────────────────────────

  /**
   * Stops THIS instance from crediting or clawing back anything from now on (it only ignores the rows it is handed). For the demo seed,
   * which drives the demo orders through the real services in its own process and writes the demo's earning lines itself, dated to the
   * legs, so the result is the same whether `riderIncentivesEnabled` was on before the seed or not. A running API is another
   * process with its own instance: real riders keep earning while the seed runs.
   */
  mute(): void {
    this.muted = true;
  }

  /** Called with every ledger row once it is written. Never throws. */
  onEvent(row: DeliveryTaskEvent): Promise<void> {
    if (this.muted) return Promise.resolve();
    const run = this.chain.then(() => this.handle(row)).catch((e: Error) => this.logger.warn(`incentive for ${row.type} ${row.id} not written: ${e.message}`));
    this.chain = run;
    return run;
  }

  private async handle(row: DeliveryTaskEvent): Promise<void> {
    if (row.type === 'voided') return this.voidTask(row);
    const meta = this.metaOf(row);
    const bases = creditsOf({ type: row.type, kind: row.kind, riderId: row.riderId, meta });
    if (!bases.length) return;
    const cfg = await this.config();
    if (!cfg.enabled) return;
    const codes = codesOf(row.parcelIds);
    for (const basis of bases) {
      if (await this.earnings.findOne({ where: { traceEventId: row.id, basis }, select: { id: true } })) continue; // already credited: a replayed event
      const rate = await this.rateFor(row.hubId, basis, cfg);
      if (!(rate > 0)) continue;
      const fresh = codes.length ? await this.uncredited(row.riderId as string, basis, row.kind, codes) : [];
      const parcels = codes.length ? fresh.length : 1;
      if (parcels < 1) continue; // every box of this leg was already counted on a sibling order
      const when = new Date(row.at);
      const period = periodOf(when, await this.zoneOf(row.hubId), cfg.period);
      try {
        await this.earnings.save(
          this.earnings.create({
            riderId: row.riderId as string,
            hubId: row.hubId ?? null,
            traceEventId: row.id,
            taskId: row.taskId,
            orderReference: row.orderReference,
            kind: row.kind,
            basis,
            parcels,
            codes: codes.length ? JSON.stringify(fresh) : null,
            rateUsd: rate,
            amountUsd: amountOf(parcels, rate),
            status: 'pending',
            periodStart: period.start,
            periodEnd: period.end,
            earnedAt: when,
          }),
        );
      } catch (e) {
        // A second writer got there first (the unique key of event + basis): that is the idempotency, not an error.
        if (await this.earnings.findOne({ where: { traceEventId: row.id, basis }, select: { id: true } })) continue;
        throw e;
      }
      this.emitter.toUser(row.riderId as string, 'earnings:updated', { reason: 'credited' });
      this.emitter.toRoles(PAY_ROOMS, 'riderPay:updated', { reason: 'credited', riderId: row.riderId });
    }
  }

  private metaOf(row: DeliveryTaskEvent): Record<string, unknown> {
    try {
      return row.meta ? (JSON.parse(row.meta) as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  /** The codes none of the rider's live credits (same basis and leg kind) counted yet: the same box on sibling orders is counted once. */
  private async uncredited(riderId: string, basis: EarningBasis, kind: string, codes: string[]): Promise<string[]> {
    const qb = this.earnings
      .createQueryBuilder('e')
      .select(['e.id', 'e.codes'])
      .where('e.riderId = :riderId AND e.basis = :basis AND e.kind = :kind AND e.status != :voided', { riderId, basis, kind, voided: 'voided' })
      .andWhere(new Brackets((w) => codes.forEach((c, i) => w.orWhere(`e.codes LIKE :c${i}`, { [`c${i}`]: `%${JSON.stringify(c).replace(/[\\%_]/g, '\\$&')}%` }))));
    const have = new Set((await qb.getMany()).flatMap((e) => codesOf(e.codes)));
    return codes.filter((c) => !have.has(c));
  }

  /**
   * A leg was voided. Before it earned (an order cancelled, a refund of an open leg) its pending and approved credits are voided and a
   * paid one is left alone. When a DELIVERED leg is reversed (`meta.reversal`: the customer never got the parcel) the credit is
   * clawed back by the same rule at every step: pending / approved -> voided with the reason; already paid (or on its way to being
   * paid: `sending`) -> a new negative adjustment line, pending, in the current period, linked to the original by `adjustsId`.
   */
  private async voidTask(row: DeliveryTaskEvent): Promise<void> {
    const reason = (row.reason ?? 'Leg voided').slice(0, 200);
    const reversal = this.metaOf(row).reversal === true;
    const open = await this.earnings.find({ where: { taskId: row.taskId, status: In(['pending', 'approved'] as EarningStatus[]) } });
    const now = new Date();
    for (const l of open) await this.earnings.update({ id: l.id, status: l.status }, { status: 'voided', voidReason: reason, voidedAt: now, voidedById: 'system' });
    if (open.length) await this.audit({ id: 'system', role: 'system', name: 'System' }, 'rider.earning.voided', open[0].id, `${open[0].orderReference} · ${reason}`);
    const adjusted = reversal ? await this.adjust(row, reason) : [];
    for (const rid of new Set([...open, ...adjusted].map((l) => l.riderId))) {
      this.emitter.toUser(rid, 'earnings:updated', { reason: adjusted.some((a) => a.riderId === rid) ? 'adjusted' : 'voided' });
      if (reversal) await this.tellReversal(rid, open.filter((l) => l.riderId === rid), adjusted.filter((l) => l.riderId === rid));
    }
    if (open.length || adjusted.length) this.emitter.toRoles(PAY_ROOMS, 'riderPay:updated', { reason: adjusted.length ? 'adjusted' : 'voided' });
  }

  /** The negative adjustment lines of a reversed delivery: one per paid or sending line of the task that has none yet. */
  private async adjust(row: DeliveryTaskEvent, reason: string): Promise<RiderEarning[]> {
    const paid = await this.earnings.find({ where: { taskId: row.taskId, status: In(['paid', 'sending'] as EarningStatus[]), adjustsId: IsNull() } });
    const made: RiderEarning[] = [];
    for (const orig of paid) {
      if (await this.earnings.findOne({ where: { adjustsId: orig.id }, select: { id: true } })) continue; // already clawed back: a replayed decision
      const when = new Date(row.at);
      const period = periodOf(when, await this.zoneOf(orig.hubId), DEFAULT_PERIOD);
      try {
        made.push(
          await this.earnings.save(
            this.earnings.create({
              riderId: orig.riderId,
              hubId: orig.hubId ?? null,
              traceEventId: row.id,
              taskId: orig.taskId,
              orderReference: orig.orderReference,
              kind: orig.kind,
              basis: orig.basis,
              parcels: -orig.parcels,
              codes: null,
              rateUsd: orig.rateUsd,
              amountUsd: -orig.amountUsd,
              status: 'pending',
              periodStart: period.start,
              periodEnd: period.end,
              earnedAt: when,
              adjustsId: orig.id,
              adjustReason: reason,
            }),
          ),
        );
      } catch (e) {
        if (await this.earnings.findOne({ where: { adjustsId: orig.id }, select: { id: true } })) continue;
        throw e;
      }
    }
    if (made.length) await this.audit({ id: 'system', role: 'system', name: 'System' }, 'rider.earning.adjusted', made[0].id, `${made[0].orderReference} · $${fixed2(Math.abs(r2(made.reduce((t, l) => t + l.amountUsd, 0))))} · ${reason}`);
    return made;
  }

  /** One notice to the rider whose delivery credit was taken back (cancelled, or an adjustment to come off a later payment). */
  private async tellReversal(riderId: string, voided: RiderEarning[], adjusted: RiderEarning[]): Promise<void> {
    if (!voided.length && !adjusted.length) return;
    const ref = (voided[0] ?? adjusted[0]).orderReference;
    const notice = adjusted.length
      ? { title: 'Incentive adjusted', body: `$${fixed2(Math.abs(r2(adjusted.reduce((t, l) => t + l.amountUsd, 0))))} will be deducted from your next payment: the delivery of ${ref} was reversed.` }
      : { title: 'Incentive cancelled', body: `The incentive for ${ref} was cancelled: the delivery was reversed.` };
    await this.notifications.toUser(riderId, { ...notice, type: 'earnings', extra: { view: 'earnings' } }).catch((e: Error) => this.logger.warn(`reversal notice to ${riderId} failed: ${e.message}`));
  }

  // ───────────────────────── the rider's own view ─────────────────────────

  /** `rider:earnings`: today, this week and the current period (pending vs paid) and the lines of a period, newest first. */
  async forRider(riderId: string, q: { period?: unknown; cursor?: unknown; limit?: unknown } = {}, now: Date = new Date()): Promise<RiderEarningsView> {
    const cfg = await this.config();
    const rider = await this.users.findOne({ where: { id: riderId }, select: { id: true, hubId: true } });
    const zone = await this.zoneOf(rider?.hubId ?? null);
    const current = periodOf(now, zone, cfg.period);
    const key = this.keyOf(q.period, periodKey(current.start));
    const range = keyRange(key);
    const day = dayOf(now, zone);
    const [today, week, periodTotals] = await Promise.all([this.totalsOf(riderId, 'earnedAt', day.start, day.end), this.totalsOf(riderId, 'earnedAt', current.start, current.end), this.totalsOf(riderId, 'periodStart', range.from, range.to)]);
    const page = await this.pageLines({ riderId, range }, q);
    return { enabled: cfg.enabled, period: this.periodView(key), today, week, periodTotals, lines: page.lines.map((e) => lineOf(e)), nextCursor: page.nextCursor };
  }

  /** A rider's totals over the lines whose `earnedAt` (today, this week) or `periodStart` (a pay period) falls in [from, to). */
  private async totalsOf(riderId: string, column: 'earnedAt' | 'periodStart', from: Date, to: Date): Promise<Totals> {
    const rows = await this.earnings
      .createQueryBuilder('e')
      .select('e.basis', 'basis')
      .addSelect('e.status', 'status')
      .addSelect('SUM(e.parcels)', 'parcels')
      .addSelect('SUM(e.amountUsd)', 'amountUsd')
      .addSelect('COUNT(*)', 'lines')
      .where(`e.riderId = :riderId AND e.${column} >= :from AND e.${column} < :to`, { riderId, from, to })
      .groupBy('e.basis')
      .addGroupBy('e.status')
      .getRawMany<{ basis: string; status: string; parcels: string; amountUsd: string; lines: string }>();
    const t = emptyTotals();
    for (const r of rows) addTo(t, { basis: r.basis, status: r.status, parcels: Number(r.parcels), amountUsd: Number(r.amountUsd), lines: Number(r.lines) });
    return t;
  }

  /** A period named by its key, any date inside it, or nothing (the fallback). */
  private keyOf(raw: unknown, fallback: string): string {
    if (raw === undefined || raw === null || raw === '') return fallback;
    const s = (typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '').trim();
    const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00.000Z` : s);
    if (!Number.isFinite(t)) throw new BadRequestException('Choose a valid pay period.');
    return periodKey(periodOf(new Date(t), 'UTC').start);
  }

  private async pageLines(
    scope: { riderId?: string; hubId?: string | null; range?: { from: Date; to: Date }; status?: EarningStatus },
    q: { cursor?: unknown; limit?: unknown },
  ): Promise<{ lines: RiderEarning[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(Math.floor(Number(q.limit)) || PAY_PAGE_DEFAULT, 1), PAY_PAGE_MAX);
    const qb = this.earnings.createQueryBuilder('e');
    if (scope.riderId) qb.andWhere('e.riderId = :riderId', { riderId: scope.riderId });
    if (scope.hubId) qb.andWhere('e.hubId = :hubId', { hubId: scope.hubId });
    if (scope.status) qb.andWhere('e.status = :status', { status: scope.status });
    if (scope.range) qb.andWhere('e.periodStart >= :from AND e.periodStart < :to', scope.range);
    const c = readCursor(q.cursor);
    if (c) qb.andWhere(new Brackets((w) => w.where('e.earnedAt < :cat', { cat: c.at }).orWhere('e.earnedAt = :cat AND e.id > :cid', { cat: c.at, cid: c.id })));
    const rows = await qb.orderBy('e.earnedAt', 'DESC').addOrderBy('e.id', 'ASC').take(limit + 1).getMany();
    const more = rows.length > limit;
    const lines = more ? rows.slice(0, limit) : rows;
    return { lines, nextCursor: more ? cursorOf(lines[lines.length - 1]) : null };
  }

  // ───────────────────────── finance (admin, finance, warehouse manager read-only) ─────────────────────────

  /** Admins who approve, pay and void. */
  canManage(v: Pick<PayViewer, 'role'>): boolean {
    return PAY_ADMINS.includes(v.role);
  }

  /** Who may read: finance admins everything, a warehouse manager their own warehouse. */
  private assertReader(v: PayViewer): void {
    if (this.canManage(v)) return;
    if (v.role === 'warehouse_staff' && v.hubId && tierAllows(v.role, v.tier, 'manage')) return;
    throw new BadRequestException('Only finance admins and warehouse managers can see rider pay.');
  }

  private assertManager(v: PayViewer): void {
    if (!this.canManage(v)) throw new BadRequestException('Only finance admins can approve, pay or void rider pay.');
  }

  private scopeHub(v: PayViewer, hubId: unknown): string | null {
    if (!this.canManage(v)) return v.hubId ?? null; // a manager only ever reads their own warehouse
    return typeof hubId === 'string' && hubId ? hubId : null;
  }

  /**
   * `riderPay:list`: without `riderId`, the period's riders ({@link riders}); with it, that rider's lines ({@link riderLines}).
   * `period` is a key (`2026-11-23`) or any date in it; default: the current week.
   */
  async list(v: PayViewer, q: PayQuery = {}, now: Date = new Date()) {
    return typeof q.riderId === 'string' && q.riderId ? this.riderLines(v, q, now) : this.riders(v, q, now);
  }

  /** One rider's lines for a period, newest first (cursor). */
  async riderLines(v: PayViewer, q: PayQuery, now: Date = new Date()) {
    this.assertReader(v);
    const hubId = this.scopeHub(v, q.hubId);
    const cfg = await this.config();
    const key = this.keyOf(q.period, periodKey(periodOf(now, 'UTC', cfg.period).start));
    const status = typeof q.status === 'string' && (EARNING_STATUSES as readonly string[]).includes(q.status) ? (q.status as EarningStatus) : undefined;
    const rider = await this.users.findOne({ where: { id: typeof q.riderId === 'string' ? q.riderId : '' } });
    if (!rider || rider.role !== 'rider') throw new BadRequestException('Rider not found.');
    const page = await this.pageLines({ riderId: rider.id, hubId, range: keyRange(key), status }, q);
    return { period: this.periodView(key), rider: { id: rider.id, name: rider.name, hubId: rider.hubId ?? null }, lines: page.lines.map((e) => lineOf(e, rider.name)), nextCursor: page.nextCursor, canManage: this.canManage(v) };
  }

  /** The riders of a period: pickups, deliveries, parcels, amounts and the step their lines are at. */
  async riders(v: PayViewer, q: PayQuery = {}, now: Date = new Date()) {
    this.assertReader(v);
    const hubId = this.scopeHub(v, q.hubId);
    const cfg = await this.config();
    const key = this.keyOf(q.period, periodKey(periodOf(now, 'UTC', cfg.period).start));
    const range = keyRange(key);
    const status = typeof q.status === 'string' && (EARNING_STATUSES as readonly string[]).includes(q.status) ? (q.status as EarningStatus) : undefined;
    const qb = this.earnings
      .createQueryBuilder('e')
      .select('e.riderId', 'riderId')
      .addSelect('e.basis', 'basis')
      .addSelect('e.status', 'status')
      .addSelect('SUM(e.parcels)', 'parcels')
      .addSelect('SUM(e.amountUsd)', 'amountUsd')
      .addSelect('COUNT(*)', 'lines')
      .where('e.periodStart >= :from AND e.periodStart < :to', range)
      .groupBy('e.riderId')
      .addGroupBy('e.basis')
      .addGroupBy('e.status');
    if (hubId) qb.andWhere('e.hubId = :hubId', { hubId });
    const rows = await qb.getRawMany<{ riderId: string; basis: string; status: string; parcels: string; amountUsd: string; lines: string }>();
    const byRider = new Map<string, { totals: Totals; statuses: Set<string> }>();
    const all = emptyTotals();
    for (const r of rows) {
      const item = { basis: r.basis, status: r.status, parcels: Number(r.parcels), amountUsd: Number(r.amountUsd), lines: Number(r.lines) };
      const entry = byRider.get(r.riderId) ?? { totals: emptyTotals(), statuses: new Set<string>() };
      addTo(entry.totals, item);
      if (r.status !== 'voided') entry.statuses.add(r.status);
      byRider.set(r.riderId, entry);
      addTo(all, item);
    }
    const riders = byRider.size ? await this.users.find({ where: { id: In([...byRider.keys()]) } }) : [];
    const hubIds = [...new Set(riders.map((r) => r.hubId).filter((h): h is string => !!h))];
    const hubs = hubIds.length ? await this.hubs.find({ where: { id: In(hubIds) } }) : [];
    const items = [...byRider.entries()]
      .map(([riderId, { totals, statuses }]) => {
        const rider = riders.find((r) => r.id === riderId);
        const h = hubs.find((x) => x.id === rider?.hubId);
        const only = statuses.size === 1 ? ([...statuses][0] as EarningStatus) : null;
        return { riderId, riderName: rider?.name ?? '—', hubId: rider?.hubId ?? null, hubName: h?.name ?? null, ...totals, status: statuses.size === 0 ? ('voided' as const) : (only ?? ('mixed' as const)) };
      })
      .filter((r) => (status ? r.status === status || r.status === 'mixed' : true))
      .sort((a, b) => b.amountUsd - a.amountUsd || a.riderName.localeCompare(b.riderName));
    const periods = await this.periodKeys(hubId);
    return {
      period: this.periodView(key),
      periods,
      enabled: cfg.enabled,
      rates: { pickupUsd: cfg.pickupUsd, deliveryUsd: cfg.deliveryUsd },
      riders: items,
      totals: all,
      canManage: this.canManage(v),
    };
  }

  private periodView(key: string) {
    const { from } = keyRange(key);
    const start = new Date(from.getTime() + HALF_DAY);
    return { key, start, end: new Date(start.getTime() + 7 * 86_400_000) };
  }

  /** The pay periods that have lines (newest first), plus the current week, as keys. */
  private async periodKeys(hubId: string | null): Promise<string[]> {
    const qb = this.earnings.createQueryBuilder('e').select('DISTINCT e.periodStart', 'start');
    if (hubId) qb.where('e.hubId = :hubId', { hubId });
    const rows = await qb.getRawMany<{ start: string | Date }>();
    const keys = new Set(rows.map((r) => periodKey(new Date(r.start))));
    keys.add(periodKey(periodOf(new Date(), 'UTC').start));
    return [...keys].sort().reverse().slice(0, 52);
  }

  /** The lines an action applies to: the given ids, or every line of a period (optionally one rider / warehouse) in the wanted status. */
  private async pick(v: PayViewer, body: { ids?: unknown; period?: unknown; riderId?: unknown; hubId?: unknown }, status: EarningStatus[]): Promise<RiderEarning[]> {
    if (Array.isArray(body.ids)) {
      const ids = [...new Set(body.ids.filter((x): x is string => typeof x === 'string' && !!x))];
      if (!ids.length) throw new BadRequestException('Choose at least one line.');
      if (ids.length > PAY_BATCH_MAX) throw new BadRequestException(`Choose at most ${PAY_BATCH_MAX} lines at a time.`);
      return this.earnings.find({ where: { id: In(ids), status: In(status) } });
    }
    if (body.period) {
      const range = keyRange(this.keyOf(body.period, ''));
      const qb = this.earnings.createQueryBuilder('e').where('e.status IN (:...status)', { status }).andWhere('e.periodStart >= :from AND e.periodStart < :to', range);
      if (typeof body.riderId === 'string' && body.riderId) qb.andWhere('e.riderId = :riderId', { riderId: body.riderId });
      const hubId = this.scopeHub(v, body.hubId);
      if (hubId) qb.andWhere('e.hubId = :hubId', { hubId });
      return qb.take(PAY_BATCH_MAX + 1).getMany().then((rows) => {
        if (rows.length > PAY_BATCH_MAX) throw new BadRequestException(`Choose at most ${PAY_BATCH_MAX} lines at a time.`);
        return rows;
      });
    }
    throw new BadRequestException('Choose the lines or a period.');
  }

  /** A rider's `approved` lines: those of one pay period (`periodStart`: a key or any date in it), or all of them. Oldest first. */
  async approvedLines(riderId: string, periodStart?: unknown): Promise<RiderEarning[]> {
    const qb = this.earnings.createQueryBuilder('e').where('e.riderId = :riderId AND e.status = :s', { riderId, s: 'approved' });
    if (periodStart !== undefined && periodStart !== null && periodStart !== '') qb.andWhere('e.periodStart >= :from AND e.periodStart < :to', keyRange(this.keyOf(periodStart, '')));
    const rows = await qb.orderBy('e.earnedAt', 'ASC').addOrderBy('e.id', 'ASC').take(PAY_BATCH_MAX + 1).getMany();
    if (rows.length > PAY_BATCH_MAX) throw new BadRequestException(`Choose at most ${PAY_BATCH_MAX} lines at a time.`);
    return rows;
  }

  private summary(lines: RiderEarning[]) {
    return { updated: lines.length, amountUsd: r2(lines.reduce((s, l) => s + l.amountUsd, 0)), parcels: lines.reduce((s, l) => s + l.parcels, 0) };
  }

  /** `riderPay:approve { ids | period [+ riderId, hubId] }`: pending lines become approved. */
  async approve(v: PayViewer, body: { ids?: unknown; period?: unknown; riderId?: unknown; hubId?: unknown }) {
    this.assertManager(v);
    const lines = await this.pick(v, body, ['pending']);
    if (!lines.length) throw new BadRequestException('There are no pending lines to approve.');
    const now = new Date();
    for (const l of lines) await this.earnings.update({ id: l.id, status: 'pending' }, { status: 'approved', approvedAt: now, approvedById: v.id });
    const out = this.summary(lines);
    await this.audit(v, 'rider.pay.approved', lines[0].id, `${out.updated} line(s) · $${fixed2(out.amountUsd)}`);
    this.pushed(lines, 'approved');
    return out;
  }

  /** `riderPay:markPaid { ids | period, reference }`: approved lines become paid (paid outside the app); each rider is told once. */
  async markPaid(v: PayViewer, body: { ids?: unknown; period?: unknown; riderId?: unknown; hubId?: unknown; reference?: unknown }) {
    this.assertManager(v);
    const reference = str(body.reference, 'Payment reference', { min: 2, max: 80 });
    const lines = await this.pick(v, body, ['approved']);
    if (!lines.length) throw new BadRequestException('Only approved lines can be marked paid. Approve them first.');
    const now = new Date();
    for (const l of lines) await this.earnings.update({ id: l.id, status: 'approved' }, { status: 'paid', paidAt: now, paidById: v.id, paidRef: reference });
    const out = this.summary(lines);
    await this.audit(v, 'rider.pay.paid', lines[0].id, `${out.updated} line(s) · $${fixed2(out.amountUsd)} · ref ${reference}`);
    // One notice per rider, with their own total.
    for (const riderId of new Set(lines.map((l) => l.riderId))) {
      const mine = lines.filter((l) => l.riderId === riderId);
      const total = r2(mine.reduce((s, l) => s + l.amountUsd, 0));
      const parcels = mine.reduce((s, l) => s + l.parcels, 0);
      await this.notifications
        .toUser(riderId, { title: 'Incentive paid', body: `$${fixed2(total)} for ${parcels} parcel${parcels === 1 ? '' : 's'} was paid. Reference ${reference}.`, type: 'earnings', extra: { view: 'earnings' } })
        .catch((e: Error) => this.logger.warn(`paid notice to ${riderId} failed: ${e.message}`));
    }
    this.pushed(lines, 'paid');
    return { ...out, reference };
  }

  /** `riderPay:void { id | ids, reason }`: a line is voided with a reason (it is never edited), whatever step it was at. */
  async voidLines(v: PayViewer, body: { id?: unknown; ids?: unknown; reason?: unknown }) {
    this.assertManager(v);
    const reason = str(body.reason, 'Reason', { min: 3, max: 200 });
    const ids = Array.isArray(body.ids) ? body.ids : typeof body.id === 'string' ? [body.id] : [];
    const lines = await this.pick(v, { ids }, ['pending', 'approved', 'paid']);
    if (!lines.length) {
      const locked = ids.length ? await this.earnings.count({ where: { id: In(ids.filter((x): x is string => typeof x === 'string')), status: 'sending' } }) : 0;
      throw new BadRequestException(locked ? 'Those lines are being paid by mobile money. Wait for the result.' : 'Those lines cannot be voided.');
    }
    const now = new Date();
    for (const l of lines) await this.earnings.update({ id: l.id }, { status: 'voided', voidReason: reason, voidedAt: now, voidedById: v.id });
    const out = this.summary(lines);
    await this.audit(v, 'rider.earning.voided', lines[0].id, `${lines.length === 1 ? `${lines[0].orderReference} · ` : `${out.updated} line(s) · `}${reason}`);
    this.pushed(lines, 'voided');
    return out;
  }

  private pushed(lines: RiderEarning[], reason: string): void {
    for (const riderId of new Set(lines.map((l) => l.riderId))) this.emitter.toUser(riderId, 'earnings:updated', { reason });
    this.emitter.toRoles(PAY_ROOMS, 'riderPay:updated', { reason });
  }

  /** `riderPay:export { period, riderId?, hubId?, status?, locale? }`: every line of the period as a CSV (UTF-8 with BOM, CRLF). */
  async exportCsv(v: PayViewer, q: { period?: unknown; riderId?: unknown; hubId?: unknown; status?: unknown }, locale: Locale, now: Date = new Date()) {
    this.assertReader(v);
    const hubId = this.scopeHub(v, q.hubId);
    const cfg = await this.config();
    const key = this.keyOf(q.period, periodKey(periodOf(now, 'UTC', cfg.period).start));
    const range = keyRange(key);
    const qb = this.earnings.createQueryBuilder('e').where('e.periodStart >= :from AND e.periodStart < :to', range);
    if (hubId) qb.andWhere('e.hubId = :hubId', { hubId });
    if (typeof q.riderId === 'string' && q.riderId) qb.andWhere('e.riderId = :riderId', { riderId: q.riderId });
    if (typeof q.status === 'string' && (EARNING_STATUSES as readonly string[]).includes(q.status)) qb.andWhere('e.status = :status', { status: q.status });
    const rows = await qb.orderBy('e.riderId', 'ASC').addOrderBy('e.earnedAt', 'ASC').addOrderBy('e.id', 'ASC').take(PAY_EXPORT_MAX + 1).getMany();
    const truncated = rows.length > PAY_EXPORT_MAX;
    const items = rows.slice(0, PAY_EXPORT_MAX);
    const users = items.length ? await this.users.find({ where: { id: In([...new Set(items.map((e) => e.riderId))]) } }) : [];
    const hubIds = [...new Set(items.map((e) => e.hubId).filter((h): h is string => !!h))];
    const hubs = hubIds.length ? await this.hubs.find({ where: { id: In(hubIds) } }) : [];
    const csv = toCsv(earningsCsvRows(items.map((e) => Object.assign(e, { riderName: users.find((u) => u.id === e.riderId)?.name ?? '', hubName: hubs.find((h) => h.id === e.hubId)?.name ?? '' })), locale));
    return { filename: `rider-pay-${key}.csv`, csv, rows: items.length, truncated };
  }

  /** `riderPay:hubRates`: every warehouse (a manager: their own) with its own rates (null = the platform rate) and the rates in force. */
  async hubRates(v: PayViewer) {
    this.assertReader(v);
    const hubId = this.scopeHub(v, null);
    const [cfg, hubs, ops] = await Promise.all([this.config(), this.hubs.find({ where: hubId ? { id: hubId } : {}, order: { name: 'ASC' } }), this.hubOps.find()]);
    return {
      platform: { pickupUsd: cfg.pickupUsd, deliveryUsd: cfg.deliveryUsd },
      canManage: this.canManage(v),
      hubs: hubs.map((h) => {
        const o = ops.find((x) => x.hubId === h.id);
        return { hubId: h.id, name: h.name, city: h.city, ratePickupUsd: o?.ratePickupUsd ?? null, rateDeliveryUsd: o?.rateDeliveryUsd ?? null };
      }),
    };
  }

  // ───────────────────────── audit ─────────────────────────

  async audit(actor: { id: string; role: string; name: string }, action: string, entityId: string, detail: string): Promise<void> {
    const log = await this.audits.save(this.audits.create({ actor: actor.name, role: actor.role, action, entity: 'rider_earning', entityId, detail: detail.slice(0, 1000) })).catch(() => null);
    if (log) this.emitter.toRoles(AUDIT_ROLES, 'audit:created', log);
  }
}
