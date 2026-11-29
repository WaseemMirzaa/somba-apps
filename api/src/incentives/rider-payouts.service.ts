import { BadRequestException, Inject, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, Repository } from 'typeorm';
import { RiderEarning, RiderPayout, RiderPayoutStatus, User } from '../database/entities';
import { fixed2 } from '../finance/finance.util';
import { NotificationsService } from '../notifications/notifications.service';
import { PAWAPAY_CLIENT, PawapayClient, PawapayRejectedError, PawapayUnavailableError } from '../payments/pawapay.provider';
import { PaymentsService } from '../payments/payments.service';
import { RealtimeEmitter } from '../realtime/realtime-emitter';
import { IncentivesService, PAY_ROOMS, PayViewer } from './incentives.service';
import {
  BAD_NUMBER,
  OPERATOR_LABELS,
  PAYOUT_OPERATORS,
  PayoutOperator,
  formatPhone,
  guessOperator,
  isOperator,
  maskPhone,
  normalizePhone,
} from './payout-account';

/** Why a payout cannot be made while pawaPay is not configured (also the text of the disabled button on the web). */
export const NOT_CONNECTED = 'pawaPay is not connected. Pay by hand and mark the lines paid.';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** A payout that stayed `requested` this long (the process stopped between locking the lines and asking pawaPay) is sent again: same id, so pawaPay ignores a duplicate. */
const STALE_REQUESTED_MS = 60_000;
const SWEEP_MS = 120_000;
export const PAYOUT_PAGE_MAX = 50;

/** What a rider (or finance) reads and writes: the number, its network, and how the screen should offer the choice. */
export interface PayoutAccountView {
  /** E.164 (`+243…`) or null. Only the rider and finance receive it in full. */
  phone: string | null;
  phoneFormatted: string | null;
  phoneMasked: string | null;
  operator: PayoutOperator | null;
  operatorLabel: string | null;
  updatedAt: Date | null;
  /** True when pawaPay is connected: the network is predicted from the number and the choice is only a fallback. */
  predicts: boolean;
  operators: { code: PayoutOperator; label: string }[];
}

export interface PayoutView {
  id: string;
  riderId: string;
  riderName?: string;
  reference: string;
  amountUsd: number;
  lineCount: number;
  phoneMasked: string;
  provider: string;
  operatorLabel: string | null;
  status: RiderPayoutStatus;
  failureReason: string | null;
  receiptRef: string | null;
  createdAt: Date;
  paidAt: Date | null;
}

const operatorOf = (provider: string | null | undefined): PayoutOperator | null => (isOperator(provider) ? provider : null);

const viewOf = (p: RiderPayout, riderName?: string): PayoutView => ({
  id: p.id,
  riderId: p.riderId,
  ...(riderName !== undefined ? { riderName } : {}),
  reference: p.reference,
  amountUsd: p.amountUsd,
  lineCount: p.lineCount,
  phoneMasked: maskPhone(p.phone),
  provider: p.provider,
  operatorLabel: operatorOf(p.provider) ? OPERATOR_LABELS[operatorOf(p.provider) as PayoutOperator] : null,
  status: p.status,
  failureReason: p.failureReason ?? null,
  receiptRef: p.receiptRef ?? null,
  createdAt: p.createdAt,
  paidAt: p.paidAt ?? null,
});

/**
 * Rider payouts by mobile money (R7 / F3, docs/contracts/rider-incentives.md section 9): the rider's payout number, and finance's
 * "Pay by mobile money": one payout of a rider's approved lines through pawaPay, built like the seller payouts (`PayoutsService`):
 *
 *  - the lines are locked as `sending` first, in ONE conditional update (`approved` -> `sending`), so two clicks, a hand "mark paid" and a
 *    void can never touch the same line twice; the payout row's id is the pawaPay payout id, so a repeated send is a duplicate pawaPay ignores;
 *  - pawaPay's callback (`PaymentsService.handlePawapayCallback`) and a status check every two minutes settle it, and only after a
 *    status check of pawaPay itself: success -> lines `paid` with the receipt and the rider is told; failure -> lines back to `approved`
 *    with the reason and finance is told.
 */
@Injectable()
export class RiderPayoutsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RiderPayoutsService.name);
  private sweeper: NodeJS.Timeout | null = null;
  /** One payout at a time per rider in this process (the conditional update guards the rest). */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    @InjectRepository(RiderEarning) private readonly earnings: Repository<RiderEarning>,
    @InjectRepository(RiderPayout) private readonly payouts: Repository<RiderPayout>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly incentives: IncentivesService,
    private readonly notifications: NotificationsService,
    private readonly emitter: RealtimeEmitter,
    /** Not `PaymentsService | null`: a union erases the type Nest injects by. */
    @Optional() private readonly payments?: PaymentsService,
    @Optional() @Inject(PAWAPAY_CLIENT) private readonly pawapay: PawapayClient | null = null,
  ) {}

  onModuleInit(): void {
    if (!this.pawapay) return;
    // pawaPay's payout callbacks arrive on the payments webhook; a payout whose callback was missed is checked here.
    this.payments?.registerPayoutCallbackHandler((ref) => this.reconcile(ref));
    this.sweeper = setInterval(() => void this.sweep().catch(() => undefined), SWEEP_MS);
    this.sweeper.unref();
  }

  onModuleDestroy(): void {
    if (this.sweeper) clearInterval(this.sweeper);
  }

  /** Can a payout be sent now (pawaPay is configured)? */
  get connected(): boolean {
    return !!this.pawapay;
  }

  private assertFinance(v: PayViewer): void {
    if (!this.incentives.canManage(v)) throw new BadRequestException("Only finance admins can see or change a rider's payout number.");
  }

  // ───────────────────────── the payout number ─────────────────────────

  private accountView(u: Pick<User, 'payoutPhone' | 'payoutOperator' | 'payoutUpdatedAt'>, full: boolean): PayoutAccountView {
    const phone = u.payoutPhone ?? null;
    const operator = operatorOf(u.payoutOperator);
    return {
      phone: full ? phone : null,
      phoneFormatted: full && phone ? formatPhone(phone) : null,
      phoneMasked: phone ? maskPhone(phone) : null,
      operator,
      operatorLabel: operator ? OPERATOR_LABELS[operator] : null,
      updatedAt: u.payoutUpdatedAt ?? null,
      predicts: this.connected,
      operators: PAYOUT_OPERATORS.map((code) => ({ code, label: OPERATOR_LABELS[code] })),
    };
  }

  private async riderOf(id: unknown): Promise<User> {
    const rider = typeof id === 'string' && id ? await this.users.findOne({ where: { id } }) : null;
    if (!rider || rider.role !== 'rider') throw new BadRequestException('Rider not found.');
    return rider;
  }

  /** `rider:payoutAccount:get`: the rider's own number and network, in full. */
  async own(riderId: string): Promise<PayoutAccountView> {
    return this.accountView(await this.riderOf(riderId), true);
  }

  /** `riderPay:payoutAccount { riderId }`: finance reads a rider's number in full (to edit it). */
  async of(v: PayViewer, riderId: unknown): Promise<PayoutAccountView> {
    this.assertFinance(v);
    return this.accountView(await this.riderOf(riderId), true);
  }

  /**
   * Save a rider's number. The number must be a DRC mobile number (E.164 is stored). The network is predicted by pawaPay when it is
   * connected; the chosen one is the fallback (pawaPay unreachable, or a network we do not pay to) and the only source when it is not.
   * An empty `phone` removes the number. A repeated, identical save changes nothing and tells nobody.
   */
  async save(rider: User, body: { phone?: unknown; operator?: unknown }, actor: { id: string; role: string; name: string }): Promise<PayoutAccountView> {
    const self = actor.id === rider.id;
    const raw = typeof body.phone === 'string' ? body.phone.trim() : body.phone;
    if (raw === '' || raw === null) {
      if (!rider.payoutPhone) return this.accountView(rider, true);
      await this.users.update({ id: rider.id }, { payoutPhone: null, payoutOperator: null, payoutUpdatedAt: new Date() });
      await this.afterSave(rider, actor, null, null, self);
      return this.accountView(await this.riderOf(rider.id), true);
    }
    const phone = normalizePhone(raw);
    if (!phone) throw new BadRequestException(BAD_NUMBER);
    const chosen = body.operator === undefined || body.operator === null || body.operator === '' ? null : body.operator;
    if (chosen !== null && !isOperator(chosen)) throw new BadRequestException('Choose a valid mobile-money network.');
    let operator: PayoutOperator | null = null;
    if (this.pawapay) {
      try {
        const predicted = await this.pawapay.predictProvider(phone);
        if (isOperator(predicted)) operator = predicted;
      } catch (e) {
        if (!(e instanceof PawapayRejectedError) && !(e instanceof PawapayUnavailableError)) throw e;
        if (e instanceof PawapayRejectedError && !chosen) throw new BadRequestException('pawaPay could not tell the network of this number. Check the number.');
        this.logger.warn(`Could not predict the network of a rider's number: ${e.message}`);
      }
    }
    operator = operator ?? (chosen as PayoutOperator | null);
    if (!operator) throw new BadRequestException('Choose the mobile-money network of this number.');
    if (rider.payoutPhone === phone && rider.payoutOperator === operator) return this.accountView(rider, true);
    await this.users.update({ id: rider.id }, { payoutPhone: phone, payoutOperator: operator, payoutUpdatedAt: new Date() });
    await this.afterSave(rider, actor, phone, operator, self);
    return this.accountView(await this.riderOf(rider.id), true);
  }

  /** `rider:payoutAccount:set { phone, operator? }`: a rider sets their own. */
  async setOwn(riderId: string, body: { phone?: unknown; operator?: unknown }): Promise<PayoutAccountView> {
    const rider = await this.riderOf(riderId);
    return this.save(rider, body, { id: rider.id, role: 'rider', name: rider.name });
  }

  /** `riderPay:setPayoutAccount { riderId, phone, operator? }`: finance sets or removes a rider's. */
  async setFor(v: PayViewer, body: { riderId?: unknown; phone?: unknown; operator?: unknown }): Promise<PayoutAccountView> {
    this.assertFinance(v);
    return this.save(await this.riderOf(body.riderId), body, { id: v.id, role: v.role, name: v.name });
  }

  /** Audit (the number is masked there), tell the rider, and refresh the finance page. */
  private async afterSave(rider: User, actor: { id: string; role: string; name: string }, phone: string | null, operator: PayoutOperator | null, self: boolean): Promise<void> {
    const label = operator ? OPERATOR_LABELS[operator] : '';
    await this.incentives.audit(actor, 'rider.payout_account.updated', rider.id, `${rider.name} · ${phone ? `${maskPhone(phone)} (${label})` : 'removed'}`);
    const shown = phone ? maskPhone(phone) : '';
    await this.notifications
      .toUser(rider.id, {
        title: 'Payout number changed',
        body: phone
          ? self
            ? `Your payout number is now ${shown} (${label}).`
            : `Finance changed your payout number. It is now ${shown} (${label}).`
          : self
            ? 'Your payout number was removed.'
            : 'Finance removed your payout number.',
        type: 'earnings',
        extra: { view: 'profile' },
      })
      .catch((e: Error) => this.logger.warn(`payout number notice to ${rider.id} failed: ${e.message}`));
    this.emitter.toUser(rider.id, 'payoutAccount:updated', { reason: self ? 'self' : 'finance' });
    this.emitter.toRoles(PAY_ROOMS, 'riderPay:updated', { reason: 'account', riderId: rider.id });
  }

  // ───────────────────────── paying ─────────────────────────

  private async serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    this.locks.set(key, run);
    try {
      return await run;
    } finally {
      if (this.locks.get(key) === run) this.locks.delete(key);
    }
  }

  /**
   * `riderPay:payMobileMoney { riderId, periodStart? }` (finance): one payout of the rider's APPROVED lines (those of the period named
   * by `periodStart`, a key or any date in it; without it, every approved line), to the number they set, through pawaPay.
   */
  async payMobileMoney(v: PayViewer, body: { riderId?: unknown; periodStart?: unknown }): Promise<PayoutView> {
    this.assertFinance(v);
    if (!this.pawapay) throw new BadRequestException(NOT_CONNECTED);
    const rider = await this.riderOf(body.riderId);
    return this.serialized(rider.id, () => this.pay(v, rider, body.periodStart));
  }

  private async pay(v: PayViewer, rider: User, periodStart: unknown): Promise<PayoutView> {
    const phone = rider.payoutPhone ? normalizePhone(rider.payoutPhone) : null;
    if (!phone) throw new BadRequestException('This rider has no payout number. Add one here, or ask the rider to set it in the app.');
    const lines = await this.incentives.approvedLines(rider.id, periodStart);
    if (!lines.length) throw new BadRequestException('There are no approved lines to pay for this rider.');
    const amountUsd = r2(lines.reduce((s, l) => s + l.amountUsd, 0));
    if (!(amountUsd > 0)) throw new BadRequestException('The approved lines add up to nothing: there is nothing to send. Approve more lines, or mark them paid by hand.');
    let provider = operatorOf(rider.payoutOperator) as string | null;
    if (!provider) {
      try {
        provider = await (this.pawapay as PawapayClient).predictProvider(phone);
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
    }
    const row = await this.payouts.save(
      this.payouts.create({
        riderId: rider.id,
        reference: RiderPayoutsService.newReference(),
        amountUsd,
        lineIds: JSON.stringify(lines.map((l) => l.id)),
        lineCount: lines.length,
        phone,
        provider,
        providerRef: null,
        status: 'requested',
        createdBy: v.id,
      }),
    );
    // Lock the lines: ONE conditional update. If any line changed in the meantime (approved -> voided, marked paid by hand, taken by another payout) nothing is sent.
    const ids = lines.map((l) => l.id);
    const res = await this.earnings.createQueryBuilder().update(RiderEarning).set({ status: 'sending', payoutId: row.id, payoutNote: null }).where('id IN (:...ids) AND status = :s', { ids, s: 'approved' }).execute();
    if (res.affected !== ids.length) {
      await this.earnings.createQueryBuilder().update(RiderEarning).set({ status: 'approved', payoutId: null }).where('payoutId = :p AND status = :s', { p: row.id, s: 'sending' }).execute();
      await this.payouts.delete({ id: row.id });
      throw new BadRequestException('Some of these lines changed while the payout was being made. Refresh and try again.');
    }
    await this.incentives.audit(v, 'rider.pay.mobile_money', row.id, `${row.reference} · ${lines.length} line(s) · $${fixed2(amountUsd)}`);
    this.push(rider.id, 'sending');
    return viewOf(await this.send(row.id), rider.name);
  }

  /** Ask pawaPay to pay (idempotent: the payout row's id is pawaPay's id). A refusal fails the payout; no answer leaves it for the status check. */
  private async send(id: string): Promise<RiderPayout> {
    const payout = (await this.payouts.findOne({ where: { id } }))!;
    if (!this.pawapay || (payout.status !== 'requested' && payout.status !== 'sending')) return payout;
    try {
      await this.pawapay.payout({ payoutId: payout.id, amountUsd: payout.amountUsd, phone: payout.phone, provider: payout.provider, reference: payout.reference });
    } catch (e) {
      if (e instanceof PawapayUnavailableError) {
        // No answer: the transfer may exist; it stays `sending` and the status check settles it.
        this.logger.warn(`Rider payout ${payout.reference} sent without confirmation: ${e.message}`);
      } else {
        const reason = (e as Error).message;
        await this.fail(payout, reason);
        throw new BadRequestException(`pawaPay refused the payout: ${reason}`);
      }
    }
    await this.payouts.update({ id: payout.id, status: 'requested' }, { status: 'sending', providerRef: payout.id });
    return (await this.payouts.findOne({ where: { id } }))!;
  }

  // ───────────────────────── settling ─────────────────────────

  /** pawaPay's final word on a payout (callback or status check): COMPLETED -> lines paid; FAILED -> lines back to approved. */
  async reconcile(ref: string): Promise<void> {
    if (!this.pawapay) return;
    const payout = await this.payouts.findOne({ where: { id: ref } });
    if (!payout || (payout.status !== 'sending' && payout.status !== 'requested')) return;
    let s;
    try {
      s = await this.pawapay.check('payouts', payout.id);
    } catch (e) {
      this.logger.warn(`Rider payout status check failed for ${payout.reference}: ${(e as Error).message}`);
      return;
    }
    if (!s.found || !s.final) return;
    if (s.succeeded) await this.succeed(payout, s.providerTransactionId ?? null);
    else await this.fail(payout, s.failureMessage ?? 'the transfer failed');
  }

  /** The job: payouts still `sending` (their callback may have been missed), and ones left `requested` by a stopped process. */
  async sweep(): Promise<void> {
    for (const p of await this.payouts.find({ where: { status: 'sending' }, take: 25 })) await this.reconcile(p.id);
    const stale = await this.payouts.find({ where: { status: 'requested', updatedAt: LessThan(new Date(Date.now() - STALE_REQUESTED_MS)) }, take: 10 });
    for (const p of stale) {
      await this.send(p.id).catch((e: Error) => this.logger.warn(`Rider payout ${p.reference} could not be sent again: ${e.message}`));
      await this.reconcile(p.id);
    }
  }

  private async succeed(payout: RiderPayout, receipt: string | null): Promise<void> {
    const won = await this.payouts.createQueryBuilder().update(RiderPayout).set({ status: 'paid', receiptRef: receipt, paidAt: new Date(), failureReason: null }).where("id = :id AND status IN ('sending','requested')", { id: payout.id }).execute();
    if (!won.affected) return; // settled by the other path (callback vs status check)
    const reference = receipt ?? payout.reference;
    await this.earnings.createQueryBuilder().update(RiderEarning).set({ status: 'paid', paidAt: new Date(), paidById: payout.createdBy, paidRef: reference.slice(0, 80) }).where('payoutId = :p AND status = :s', { p: payout.id, s: 'sending' }).execute();
    await this.incentives.audit({ id: 'system', role: 'system', name: 'pawaPay' }, 'rider.pay.paid', payout.id, `${payout.lineCount} line(s) · $${fixed2(payout.amountUsd)} · ref ${reference}`);
    await this.notifications
      .toUser(payout.riderId, { title: 'Incentive paid', body: `$${fixed2(payout.amountUsd)} was sent to your mobile-money number ${maskPhone(payout.phone)}. Reference ${reference}.`, type: 'earnings', extra: { view: 'earnings' } })
      .catch((e: Error) => this.logger.warn(`paid notice to ${payout.riderId} failed: ${e.message}`));
    this.push(payout.riderId, 'paid');
  }

  private async fail(payout: RiderPayout, reasonRaw: string): Promise<void> {
    const reason = reasonRaw.slice(0, 200);
    const won = await this.payouts.createQueryBuilder().update(RiderPayout).set({ status: 'failed', failureReason: reason.slice(0, 250) }).where("id = :id AND status IN ('sending','requested')", { id: payout.id }).execute();
    if (!won.affected) return;
    const locked = await this.earnings.find({ where: { payoutId: payout.id, status: 'sending' } });
    for (const line of locked) {
      // A delivery reversed while the money was in flight left a negative adjustment on this line: the line was never paid, so both cancel out.
      const adj = await this.earnings.findOne({ where: { adjustsId: line.id, status: 'pending' } });
      if (adj) {
        const now = new Date();
        await this.earnings.update({ id: line.id, status: 'sending' }, { status: 'voided', voidReason: adj.adjustReason ?? 'Delivery reversed', voidedAt: now, voidedById: 'system', payoutNote: reason });
        await this.earnings.update({ id: adj.id, status: 'pending' }, { status: 'voided', voidReason: 'The line was never paid: the payout failed', voidedAt: now, voidedById: 'system' });
      } else {
        await this.earnings.update({ id: line.id, status: 'sending' }, { status: 'approved', payoutId: null, payoutNote: reason });
      }
    }
    const rider = await this.users.findOne({ where: { id: payout.riderId } });
    await this.incentives.audit({ id: 'system', role: 'system', name: 'pawaPay' }, 'rider.pay.failed', payout.id, `${payout.reference} · ${reason}`);
    await this.notifications
      .toAdmins({ title: 'Rider payout failed', body: `${payout.reference} · ${rider?.name ?? 'Rider'}: ${reason.replace(/[.\s]+$/, '')}. The lines are back to approved.`, type: 'rider_pay', entityId: payout.id }, 'finance')
      .catch((e: Error) => this.logger.warn(`failure notice failed: ${e.message}`));
    this.push(payout.riderId, 'failed');
  }

  private push(riderId: string, reason: string): void {
    this.emitter.toUser(riderId, 'earnings:updated', { reason });
    this.emitter.toRoles(PAY_ROOMS, 'riderPay:updated', { reason, riderId });
  }

  // ───────────────────────── reading ─────────────────────────

  /** `riderPay:payouts { riderId?, status?, cursor?, limit? }` (finance): payout history, newest first. */
  async history(v: PayViewer, q: { riderId?: unknown; status?: unknown; cursor?: unknown; limit?: unknown } = {}) {
    this.assertFinance(v);
    const limit = Math.min(Math.max(Math.floor(Number(q.limit)) || 20, 1), PAYOUT_PAGE_MAX);
    const qb = this.payouts.createQueryBuilder('p');
    if (typeof q.riderId === 'string' && q.riderId) qb.andWhere('p.riderId = :r', { r: q.riderId });
    if (typeof q.status === 'string' && q.status) qb.andWhere('p.status = :st', { st: q.status });
    const c = typeof q.cursor === 'string' ? Number(Buffer.from(q.cursor, 'base64url').toString('utf8')) : NaN;
    if (Number.isFinite(c)) qb.andWhere('p.createdAt < :c', { c: new Date(c) });
    const rows = await qb.orderBy('p.createdAt', 'DESC').addOrderBy('p.id', 'ASC').take(limit + 1).getMany();
    const more = rows.length > limit;
    const page = more ? rows.slice(0, limit) : rows;
    const names = page.length ? await this.users.find({ where: { id: In([...new Set(page.map((p) => p.riderId))]) }, select: { id: true, name: true } }) : [];
    return {
      payouts: page.map((p) => viewOf(p, names.find((n) => n.id === p.riderId)?.name)),
      nextCursor: more ? Buffer.from(String(new Date(page[page.length - 1].createdAt).getTime())).toString('base64url') : null,
      connected: this.connected,
    };
  }

  /**
   * What `riderPay:list` adds for each rider of the page: the masked number and network, whether a payout can be made, and the last
   * payout. The number is NEVER sent in full here (finance reads it with `riderPay:payoutAccount` when editing; warehouse managers never do).
   */
  async decorate<T extends { riders?: { riderId: string }[] }>(answer: T, v: PayViewer): Promise<T & { mobileMoney: { connected: boolean; reason: string | null } }> {
    const mobileMoney = { connected: this.connected, reason: this.connected ? null : NOT_CONNECTED };
    if (!Array.isArray(answer.riders) || !answer.riders.length) return { ...answer, mobileMoney };
    const ids = answer.riders.map((r) => r.riderId);
    const [users, last] = await Promise.all([this.users.find({ where: { id: In(ids) }, select: { id: true, payoutPhone: true, payoutOperator: true, payoutUpdatedAt: true } }), this.lastPayouts(ids)]);
    const riders = answer.riders.map((r) => {
      const u = users.find((x) => x.id === r.riderId);
      const operator = operatorOf(u?.payoutOperator);
      const l = last.get(r.riderId);
      return {
        ...r,
        hasPayoutAccount: !!u?.payoutPhone,
        payoutPhoneMasked: u?.payoutPhone ? maskPhone(u.payoutPhone) : null,
        payoutOperator: operator,
        payoutOperatorLabel: operator ? OPERATOR_LABELS[operator] : null,
        ...(!this.incentives.canManage(v) ? {} : { lastPayout: l ? { id: l.id, reference: l.reference, status: l.status, amountUsd: l.amountUsd, failureReason: l.failureReason ?? null, createdAt: l.createdAt, paidAt: l.paidAt ?? null } : null, suggestedOperator: guessOperator(u?.payoutPhone) }),
      };
    });
    return { ...answer, riders, mobileMoney };
  }

  private async lastPayouts(riderIds: string[]): Promise<Map<string, RiderPayout>> {
    const rows = await this.payouts.find({ where: { riderId: In(riderIds) }, order: { createdAt: 'DESC' }, take: 500 });
    const out = new Map<string, RiderPayout>();
    for (const p of rows) if (!out.has(p.riderId)) out.set(p.riderId, p);
    return out;
  }

  /** One payout by id (finance). */
  async one(v: PayViewer, id: unknown): Promise<PayoutView> {
    this.assertFinance(v);
    const p = typeof id === 'string' ? await this.payouts.findOne({ where: { id } }) : null;
    if (!p) throw new NotFoundException('Payout not found.');
    return viewOf(p);
  }

  private static newReference(): string {
    return `RP-${Date.now().toString().slice(-6)}${Math.floor(100 + Math.random() * 900)}`.slice(0, 24);
  }
}
