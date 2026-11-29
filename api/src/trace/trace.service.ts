import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { DeliveryTask, DeliveryTaskEvent, Parcel, ParcelGroupOrder, TRACE_EVENT_TYPES, TraceEventType, User } from '../database/entities';
import { GeoPoint } from '../common/geo/geo';
import { dateInput, toCsv } from '../finance/finance.util';
import type { Locale } from '../common/locale';
import { tasksOfHub } from '../logistics/hub-scope';
import { isHubBound, touchesHub } from '../logistics/leg-rules';
import { cargoMatches } from '../logistics/parcel-rules';
import { isDeskAdmin, tierAllows } from '../logistics/tiers';
import { traceCsvRows } from './trace-csv';
import { freshPosition } from './position';

export { TRACE_EVENT_TYPES };
export type { TraceEventType };

/** A function the ledger calls with each row after it is written (see {@link TraceService.onRecorded}). */
export type TraceListener = (row: DeliveryTaskEvent) => Promise<void> | void;

/** Who did it. `system` = a job or the auto-assignment (no signed-in person). */
export interface TraceActor {
  id?: string | null;
  role?: string | null;
}

/** What the ledger needs to know about a task (a `DeliveryTask` row, or any object with these fields). */
export type TraceTask = Pick<DeliveryTask, 'id' | 'orderId' | 'orderReference' | 'kind'> &
  Partial<Pick<DeliveryTask, 'hubId' | 'riderId' | 'sellerId' | 'sellerIds' | 'disputeId' | 'replacementId' | 'exchangeId'>>;

export interface TraceInput {
  task: TraceTask;
  type: TraceEventType;
  /** The rider the row is about; default: the task's rider. Pass `null` for "nobody". */
  riderId?: string | null;
  actor?: TraceActor | null;
  reason?: string | null;
  meta?: Record<string, unknown>;
  /** Default: now. */
  at?: Date;
  /** Where the rider was. Default: for the rider-side types, the rider's last known position when it is recent; `null` = none. */
  position?: GeoPoint | null;
}

/** One row as clients see it (names resolved, JSON parsed). */
export interface TraceItem {
  id: string;
  taskId: string;
  orderId: string;
  orderReference: string;
  kind: string;
  type: TraceEventType;
  at: Date;
  riderId: string | null;
  riderName: string | null;
  actorId: string | null;
  actorRole: string | null;
  actorName: string | null;
  hubId: string | null;
  lat: number | null;
  lng: number | null;
  parcelCount: number;
  parcelIds: string[];
  reason: string | null;
  backfilled: boolean;
  /** On an `unassigned` row: the rider who got the leg next (null = nobody). */
  nextRiderId: string | null;
  nextRiderName: string | null;
}

export interface TracePage {
  items: TraceItem[];
  /** Pass it back as `cursor` for the next page; null = no more. */
  nextCursor: string | null;
}

/** Who asks: the shape of the desk's `Actor`. */
export interface TraceViewer {
  id: string;
  role: string;
  hubId?: string | null;
  tier?: string | null;
}

export interface TraceQuery {
  taskId?: unknown;
  orderId?: unknown;
  riderId?: unknown;
  from?: unknown;
  to?: unknown;
  cursor?: unknown;
  limit?: unknown;
  /** Only these event types. */
  types?: unknown;
  /** `asc` (oldest first: a timeline, the default for a task or an order) or `desc` (newest first: a history, the default for a rider). */
  order?: unknown;
}

/** The type a finished leg is recorded as: a leg that ends at a warehouse is `scanned_in`, one that ends with the rider is `delivered`. */
export const finishedType = (kind: DeliveryTask['kind']): TraceEventType => (isHubBound(kind) ? 'scanned_in' : 'delivered');

export const TRACE_DEFAULT_LIMIT = 50;
export const TRACE_MAX_LIMIT = 200;
/** One CSV export holds at most this many rows (the answer says when it was cut). */
export const TRACE_EXPORT_MAX_ROWS = 5000;

/** The rider-side moves: the rider's last known position is attached to these rows. */
const POSITION_TYPES: readonly TraceEventType[] = ['picked_up', 'in_transit', 'delivered', 'failed', 'scanned_in'];

const json = (v: unknown): string | null => {
  try {
    return v === undefined ? null : JSON.stringify(v);
  } catch {
    return null;
  }
};

const parseJson = <T>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

export const encodeCursor = (e: Pick<DeliveryTaskEvent, 'at' | 'id'>): string => Buffer.from(`${new Date(e.at).getTime()}|${e.id}`).toString('base64url');

export function decodeCursor(raw: unknown): { at: Date; id: string } | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const [ms, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
    const at = new Date(Number(ms));
    if (!id || !Number.isFinite(at.getTime())) return null;
    return { at, id };
  } catch {
    return null;
  }
}

/**
 * The trace ledger: ONE writer ({@link record}) that every status change of a delivery task goes through, and the reads that
 * turn the rows into a timeline (a task, an order) or a rider's history.
 *
 * `record` is best effort: it never throws, so a failed write can never block a transition (the task row stays the truth;
 * the ledger is the audit trail). The ledger is append-only.
 */
@Injectable()
export class TraceService {
  private readonly logger = new Logger(TraceService.name);
  /** Who wants to hear about every row after it is written (the per-parcel incentives credit from them). */
  private readonly listeners: TraceListener[] = [];

  constructor(
    @InjectRepository(DeliveryTaskEvent) private readonly events: Repository<DeliveryTaskEvent>,
    @InjectRepository(DeliveryTask) private readonly tasks: Repository<DeliveryTask>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Parcel) private readonly parcels: Repository<Parcel>,
    @InjectRepository(ParcelGroupOrder) private readonly groups: Repository<ParcelGroupOrder>,
  ) {}

  // ───────────────────────── writing ─────────────────────────

  /**
   * Write one row. Never throws (a failure is logged and `null` is returned), so callers can `await` it without a try/catch and a
   * transition is never held up by the ledger.
   */
  async record(input: TraceInput): Promise<DeliveryTaskEvent | null> {
    try {
      const { task, type } = input;
      const riderId = input.riderId !== undefined ? input.riderId : (task.riderId ?? null);
      const at = input.at ?? new Date();
      const position = input.position !== undefined ? input.position : POSITION_TYPES.includes(type) ? await this.positionOf(riderId, at) : null;
      const { codes, shared } = await this.parcelsOf(task);
      const meta: Record<string, unknown> = { ...(input.meta ?? {}) };
      // The boxes of one label set are the same boxes on every sibling order's leg: a total over several rows must count each code once.
      if (shared > 1) meta.sharedBy = shared;
      const actorRole = input.actor?.role ?? 'system';
      const row = this.events.create({
        taskId: task.id,
        orderId: task.orderId,
        orderReference: task.orderReference,
        kind: task.kind,
        type,
        riderId,
        actorId: input.actor?.id ? String(input.actor.id).slice(0, 40) : null,
        actorRole: actorRole.slice(0, 40),
        hubId: task.hubId ?? null,
        lat: position?.lat ?? null,
        lng: position?.lng ?? null,
        parcelCount: Math.max(1, codes.length),
        parcelIds: codes.length ? JSON.stringify(codes) : null,
        reason: input.reason ? String(input.reason).slice(0, 200) : null,
        meta: Object.keys(meta).length ? json(meta) : null,
        at,
      });
      const saved = await this.events.save(row);
      await this.announce(saved);
      return saved;
    } catch (e) {
      this.logger.warn(`trace ${input.type} of ${input.task?.id} not written: ${(e as Error).message}`);
      return null;
    }
  }

  /** Was this DELIVERED leg already reversed (a `voided` row with `meta.reversal`)? Makes a replayed decision write nothing more. */
  async reversed(taskId: string): Promise<boolean> {
    const rows = await this.events.find({ where: { taskId, type: 'voided' }, select: { id: true, meta: true } });
    return rows.some((r) => parseJson<Record<string, unknown>>(r.meta, {}).reversal === true);
  }

  /**
   * Listen to the ledger: `listener` is called with every row once it is written (the one hook the per-parcel incentives use, so no
   * call site has to know about them). A listener that throws is logged and ignored: it can never hold up a transition.
   */
  onRecorded(listener: TraceListener): void {
    this.listeners.push(listener);
  }

  private async announce(row: DeliveryTaskEvent): Promise<void> {
    for (const l of this.listeners) {
      try {
        await l(row);
      } catch (e) {
        this.logger.warn(`trace listener failed on ${row.type} of ${row.taskId}: ${(e as Error).message}`);
      }
    }
  }

  /**
   * A leg changed hands: `from` lost it (an `unassigned` row, naming `to` as the next rider) and `to` got it (an `assigned` row).
   * Nothing is written when the leg stays with the same rider, and each half is skipped when there is no rider on that side.
   */
  async handover(task: TraceTask, change: { from: string | null | undefined; to: string | null | undefined; actor?: TraceActor | null; reason?: string | null; at?: Date }): Promise<void> {
    const from = change.from ?? null;
    const to = change.to ?? null;
    if (from === to) return;
    const at = change.at ?? new Date();
    if (from) await this.record({ task, type: 'unassigned', riderId: from, actor: change.actor, reason: change.reason, meta: { nextRiderId: to }, at });
    // One millisecond later, so the two rows keep their order in a timeline.
    if (to) await this.record({ task, type: 'assigned', riderId: to, actor: change.actor, reason: change.reason, meta: from ? { previousRiderId: from } : undefined, at: new Date(at.getTime() + (from ? 1 : 0)) });
  }

  /** The rider's last known position, when it is recent. */
  private async positionOf(riderId: string | null, now: Date): Promise<GeoPoint | null> {
    if (!riderId) return null;
    const u = await this.users.findOne({ where: { id: riderId }, select: { id: true, lastLat: true, lastLng: true, lastPositionAt: true } });
    return freshPosition(u ? { lat: u.lastLat, lng: u.lastLng, at: u.lastPositionAt } : null, now);
  }

  /** The box labels a leg carries (codes) and how many orders share that label set. A leg with no label carries none. */
  private async parcelsOf(task: TraceTask): Promise<{ codes: string[]; shared: number }> {
    const none = { codes: [] as string[], shared: 1 };
    if (task.replacementId || task.exchangeId) return none;
    const member = await this.groups.findOne({ where: { orderId: task.orderId } });
    const rows = await this.parcels.find({
      where: member ? [{ orderId: task.orderId, voidedAt: IsNull() }, { groupId: member.groupId, voidedAt: IsNull() }] : { orderId: task.orderId, voidedAt: IsNull() },
      order: { boxNo: 'ASC' },
    });
    const mine = rows.filter((p) => cargoMatches({ kind: task.kind, sellerId: task.sellerId ?? null, sellerIds: task.sellerIds ?? null, disputeId: task.disputeId ?? null, replacementId: task.replacementId ?? null, exchangeId: task.exchangeId ?? null }, p));
    const codes = [...new Set(mine.map((p) => p.code))];
    const shared = member && codes.length ? await this.groups.count({ where: { groupId: member.groupId } }) : 1;
    return { codes, shared };
  }

  // ───────────────────────── reading ─────────────────────────

  /**
   * `trace:list`: the rows of one task, of one order, or of one rider over a period. Admins of the desk read everything;
   * warehouse staff read the legs their warehouse manages, sends or receives, and (supervisors and managers) the riders of
   * their own warehouse. Everyone else is refused.
   */
  async list(viewer: TraceViewer, q: TraceQuery): Promise<TracePage> {
    this.assertViewer(viewer);
    const taskId = typeof q.taskId === 'string' && q.taskId ? q.taskId : null;
    const orderId = typeof q.orderId === 'string' && q.orderId ? q.orderId : null;
    const riderId = typeof q.riderId === 'string' && q.riderId ? q.riderId : null;
    if (taskId) {
      const task = await this.tasks.findOne({ where: { id: taskId }, select: { id: true, hubId: true, fromHubId: true, toHubId: true } });
      if (!task) throw new NotFoundException('Delivery task not found.');
      if (viewer.hubId && !touchesHub(task as DeliveryTask, viewer.hubId)) throw new BadRequestException('This task belongs to another warehouse.');
      return this.page({ taskId }, q, 'asc');
    }
    if (orderId) {
      if (!viewer.hubId) return this.page({ orderId }, q, 'asc');
      const mine = await this.tasks.find({ where: tasksOfHub({ orderId }, viewer.hubId), select: { id: true } });
      if (!mine.length) return { items: [], nextCursor: null };
      return this.page({ orderId, taskIds: mine.map((t) => t.id) }, q, 'asc');
    }
    if (riderId) {
      await this.assertMayReadRider(viewer, riderId);
      const { from, to } = this.period(q);
      return this.page({ riderId, from, to }, q, 'desc');
    }
    throw new BadRequestException('Choose a task, an order or a rider.');
  }

  /** `rider:history`: a rider's own rows (newest first), optionally between two dates and only some types. */
  async history(riderId: string, q: TraceQuery): Promise<TracePage> {
    const from = q.from ? dateInput(q.from, false) : null;
    const to = q.to ? dateInput(q.to, true) : null;
    return this.page({ riderId, from, to }, q, 'desc');
  }

  /** `trace:export`: one rider's rows for a period as a CSV file (oldest first), at most {@link TRACE_EXPORT_MAX_ROWS}. */
  async exportRider(viewer: TraceViewer, q: TraceQuery, locale: Locale): Promise<{ filename: string; csv: string; rows: number; truncated: boolean }> {
    this.assertViewer(viewer);
    const riderId = typeof q.riderId === 'string' ? q.riderId : '';
    const rider = await this.assertMayReadRider(viewer, riderId);
    const { from, to } = this.period(q);
    const items: TraceItem[] = [];
    let cursor: string | null = null;
    let truncated = false;
    for (;;) {
      const page: TracePage = await this.page({ riderId, from, to }, { cursor, limit: TRACE_MAX_LIMIT, types: q.types }, 'asc');
      items.push(...page.items);
      cursor = page.nextCursor;
      if (!cursor) break;
      if (items.length >= TRACE_EXPORT_MAX_ROWS) {
        truncated = true;
        break;
      }
    }
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const slug = rider.name.normalize('NFD').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 40) || 'rider';
    return { filename: `trace-${slug}-${day(from)}_${day(to)}.csv`, csv: toCsv(traceCsvRows(items.slice(0, TRACE_EXPORT_MAX_ROWS), locale)), rows: Math.min(items.length, TRACE_EXPORT_MAX_ROWS), truncated };
  }

  // ───────────────────────── internals ─────────────────────────

  private assertViewer(v: TraceViewer): void {
    if (isDeskAdmin(v.role)) return;
    if (v.role === 'warehouse_staff' && v.hubId) return;
    throw new BadRequestException('Not allowed.');
  }

  /** Admins read any rider; a supervisor or manager only riders of their own warehouse. Returns the rider. */
  private async assertMayReadRider(viewer: TraceViewer, riderId: string): Promise<User> {
    if (!isDeskAdmin(viewer.role) && !tierAllows(viewer.role, viewer.tier, 'oversee')) throw new BadRequestException("Only supervisors and managers can see a rider's history.");
    const rider = await this.users.findOne({ where: { id: riderId } });
    if (!rider || rider.role !== 'rider') throw new NotFoundException('Rider not found.');
    if (viewer.hubId && rider.hubId !== viewer.hubId) throw new BadRequestException('This rider belongs to another warehouse.');
    return rider;
  }

  private period(q: TraceQuery): { from: Date; to: Date } {
    if (!q.from || !q.to) throw new BadRequestException('Choose a period.');
    const from = dateInput(q.from, false);
    const to = dateInput(q.to, true);
    if (!from || !to || from > to) throw new BadRequestException('Choose a period.');
    return { from, to };
  }

  private async page(
    scope: { taskId?: string; orderId?: string; taskIds?: string[]; riderId?: string; from?: Date | null; to?: Date | null },
    q: Pick<TraceQuery, 'cursor' | 'limit' | 'types' | 'order'>,
    defaultOrder: 'asc' | 'desc',
  ): Promise<TracePage> {
    const dir = q.order === 'asc' || q.order === 'desc' ? q.order : defaultOrder;
    const limit = Math.min(Math.max(Math.floor(Number(q.limit)) || TRACE_DEFAULT_LIMIT, 1), TRACE_MAX_LIMIT);
    const qb = this.events.createQueryBuilder('e');
    if (scope.taskId) qb.andWhere('e.taskId = :taskId', { taskId: scope.taskId });
    if (scope.orderId) qb.andWhere('e.orderId = :orderId', { orderId: scope.orderId });
    if (scope.taskIds) qb.andWhere('e.taskId IN (:...taskIds)', { taskIds: scope.taskIds.slice(0, 1000) });
    if (scope.riderId) qb.andWhere('e.riderId = :riderId', { riderId: scope.riderId });
    if (scope.from) qb.andWhere('e.at >= :from', { from: scope.from });
    if (scope.to) qb.andWhere('e.at <= :to', { to: scope.to });
    const types = (Array.isArray(q.types) ? q.types : []).map(String).filter((t): t is TraceEventType => (TRACE_EVENT_TYPES as readonly string[]).includes(t));
    if (types.length) qb.andWhere('e.type IN (:...types)', { types });
    const cur = decodeCursor(q.cursor);
    if (cur) {
      const op = dir === 'asc' ? '>' : '<';
      qb.andWhere(`(e.at ${op} :cAt OR (e.at = :cAt AND e.id ${op} :cId))`, { cAt: cur.at, cId: cur.id });
    }
    const up = dir === 'asc' ? 'ASC' : 'DESC';
    const rows = await qb.orderBy('e.at', up).addOrderBy('e.id', up).limit(limit + 1).getMany();
    const more = rows.length > limit;
    const slice = more ? rows.slice(0, limit) : rows;
    return { items: await this.view(slice), nextCursor: more ? encodeCursor(slice[slice.length - 1]) : null };
  }

  /** Rows as clients see them: names of the riders and the people who acted. */
  async view(rows: DeliveryTaskEvent[]): Promise<TraceItem[]> {
    const metas = rows.map((r) => parseJson<Record<string, unknown>>(r.meta, {}));
    const ids = new Set<string>();
    rows.forEach((r, i) => {
      if (r.riderId) ids.add(r.riderId);
      if (r.actorId && !r.actorId.startsWith('system:')) ids.add(r.actorId);
      const next = metas[i].nextRiderId;
      if (typeof next === 'string') ids.add(next);
    });
    const names = new Map<string, string>();
    if (ids.size) for (const u of await this.users.find({ where: { id: In([...ids]) }, select: { id: true, name: true } })) names.set(u.id, u.name);
    return rows.map((r, i) => {
      const next = typeof metas[i].nextRiderId === 'string' ? (metas[i].nextRiderId as string) : null;
      return {
        id: r.id,
        taskId: r.taskId,
        orderId: r.orderId,
        orderReference: r.orderReference,
        kind: r.kind,
        type: r.type,
        at: r.at,
        riderId: r.riderId,
        riderName: r.riderId ? (names.get(r.riderId) ?? null) : null,
        actorId: r.actorId,
        actorRole: r.actorRole,
        actorName: r.actorId ? (names.get(r.actorId) ?? null) : null,
        hubId: r.hubId,
        lat: r.lat,
        lng: r.lng,
        parcelCount: r.parcelCount,
        parcelIds: parseJson<string[]>(r.parcelIds, []),
        reason: r.reason,
        backfilled: metas[i].backfilled === true,
        nextRiderId: next,
        nextRiderName: next ? (names.get(next) ?? null) : null,
      };
    });
  }
}
