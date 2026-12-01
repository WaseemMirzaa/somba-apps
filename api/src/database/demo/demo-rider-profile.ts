import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { IsNull, Not } from 'typeorm';
import {
  AuditLog,
  DeliveryTask,
  DeliveryTaskEvent,
  RiderDocument,
  RiderEarning,
  RiderPayout,
  RiderShift,
  RiderVehicle,
  SupportTicket,
  User,
} from '../entities';
import type { Actor } from '../../logistics/logistics.service';
import { LogisticsService } from '../../logistics/logistics.service';
import { HubOpsSettingsService } from '../../logistics/hub-ops-settings.service';
import { DEFAULT_HUB_OPS } from '../../logistics/hub-ops-rules';
import { CUSTOMER_KINDS } from '../../logistics/leg-rules';
import { RiderComplianceService } from '../../rider-compliance/rider-compliance.service';
import { utcDay } from '../../rider-compliance/rules';
import { PrivateFilesService } from '../../sellers/private-files.service';
import { SupportService } from '../../content/support.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { periodOf } from '../../incentives/incentive-rules';
import { OPERATOR_LABELS, maskPhone } from '../../incentives/payout-account';
import { fixed2 } from '../../finance/finance.util';
import { log } from './demo-common';
import type { DemoCtx } from './demo-ctx';

const MIN = 60_000;
const H = 3_600_000;
const D = 86_400_000;

const q = (ctx: DemoCtx, sql: string, params: unknown[] = []) => ctx.ds.query(sql, params);

/** Small, stable, per-key pseudo random number in [0, 1). */
function unit(id: string, salt = ''): number {
  let h = 2166136261;
  for (const c of id + salt) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 100000) / 100000;
}

const actorOf = (u: User, hubId: string, tier: string): Actor => ({ id: u.id, role: u.role, name: u.name, hubId, tier });
const dayFrom = (offsetDays: number): string => utcDay(new Date(Date.now() + offsetDays * D));

/** Made-up numbers in the unassigned demo range (`+243 900 000 xxx`): nothing here may ever reach a real phone. */
export const PAYOUT_PHONE_TWO = '+243900000133';
export const PAYOUT_PHONE_RIDER = '+243900000131';
const PAYOUT_PROVIDER = 'AFRICELL_COD';
export const PAYOUT_FAILURE = 'The recipient number is not an active mobile-money wallet.';
export const CLAWBACK_REASON = 'Delivery not received (customer report)';

export interface ProfileReport {
  vehicles: number;
  documents: number;
  shifts: number;
  payoutNumbers: number;
  payouts: { paid: number; failed: number };
  clawback: number;
  tickets: number;
}

/**
 * R8 rider profile and pay, demo side (rider app Vehicle, Documents, Shift history, Profile > Payout number, Earnings with a paid
 * payout, a failed one and a clawback adjustment, Support). Every step goes through the real service where one exists (audit line,
 * notice, trace row) and checks what is there first, so a second run adds nothing. Nothing here messages a real person: notices go
 * to demo accounts only (`toAdmins` is never called), payouts are written only as `paid` or `failed` (the API's two-minute jobs
 * would otherwise send or poll them), and the payout numbers are made-up numbers.
 */
export async function seedRiderProfile(ctx: DemoCtx): Promise<ProfileReport> {
  const report: ProfileReport = { vehicles: 0, documents: 0, shifts: 0, payoutNumbers: 0, payouts: { paid: 0, failed: 0 }, clawback: 0, tickets: 0 };
  report.vehicles = await vehicles(ctx);
  report.documents = await documents(ctx);
  report.shifts = await shifts(ctx);
  report.payoutNumbers = await payoutNumbers(ctx);
  report.payouts = await riderPayouts(ctx);
  report.clawback = await clawback(ctx);
  report.tickets = await riderTickets(ctx);
  log(
    `✓ rider profile: ${report.vehicles} vehicle(s), ${report.documents} document(s), ${report.shifts} shift(s), ${report.payoutNumbers} payout number(s), payouts ${report.payouts.paid} paid / ${report.payouts.failed} failed, ${report.clawback} clawback adjustment(s), ${report.tickets} rider ticket(s)`,
  );
  return report;
}

/** The hub a rider belongs to and the staff member of that hub who acts on the rider's profile. */
async function staffFor(ctx: DemoCtx, riderKey: string): Promise<{ rider: User; actor: Actor }> {
  const rider = ctx.users.get(riderKey)!;
  const row = await ctx.ds.getRepository(User).findOne({ where: { id: rider.id }, select: { id: true, hubId: true } });
  const hubId = row?.hubId ?? (riderKey === 'rider.maluku' ? ctx.demoHub.id : ctx.mainHub.id);
  const staff = riderKey === 'rider.maluku' ? actorOf(ctx.users.get('warehouse.maluku')!, hubId, 'supervisor') : actorOf(ctx.users.get('warehouse.manager')!, hubId, 'manager');
  return { rider, actor: staff };
}

// ── GAP-B1 vehicles ─────────────────────────────────────────────────────────────────

async function vehicles(ctx: DemoCtx): Promise<number> {
  const compliance = ctx.app.get(RiderComplianceService);
  const repo = ctx.ds.getRepository(RiderVehicle);
  const plan: Record<string, Record<string, unknown>> = {
    rider: { type: 'motorbike', model: 'Haojue HJ125', plate: 'KN-4821-BH', colour: 'red', fuel: 'petrol', insuranceValidUntil: dayFrom(150), lastServiceOn: dayFrom(-40), nextServiceOn: dayFrom(10), odometerKm: 18450 },
    'rider.two': { type: 'bicycle', model: 'Btwin Rockrider 340', colour: 'blue', fuel: 'none', lastServiceOn: dayFrom(-20), nextServiceOn: dayFrom(70) },
    // Insurance expired and the service overdue: both show as warnings (nothing blocks the rider).
    'rider.maluku': { type: 'scooter', model: 'Yamaha Crypton', plate: 'KN-0917-ML', colour: 'black', fuel: 'petrol', insuranceValidUntil: dayFrom(-10), lastServiceOn: dayFrom(-200), nextServiceOn: dayFrom(-20), odometerKm: 32100 },
  };
  let made = 0;
  for (const [key, patch] of Object.entries(plan)) {
    const { rider, actor } = await staffFor(ctx, key);
    // Never overwrite a tester's edit: a vehicle that already has a type is left as it is.
    if ((await repo.findOne({ where: { riderId: rider.id } }))?.type) continue;
    await compliance.updateVehicle(actor, rider.id, patch);
    made++;
  }
  return made;
}

// ── GAP-B2 documents ────────────────────────────────────────────────────────────────

const SAMPLES_DIR = join(__dirname, '..', '..', '..', '..', 'deploy', 'demo', 'kyc');

/** A specimen picture (made-up data, the word SPECIMEN across it). A missing one falls back to the ID-card specimen. */
function specimen(file: string): Buffer {
  const own = join(SAMPLES_DIR, file);
  if (existsSync(own)) return readFileSync(own);
  log(`! ${file} is missing from deploy/demo/kyc: the ID-card specimen stands in for it.`);
  return readFileSync(join(SAMPLES_DIR, 'sample-id-card.jpg'));
}

async function documents(ctx: DemoCtx): Promise<number> {
  const compliance = ctx.app.get(RiderComplianceService);
  const files = ctx.app.get(PrivateFilesService);
  const repo = ctx.ds.getRepository(RiderDocument);
  const reviewer = actorOf(ctx.users.get('warehouse.supervisor')!, ctx.mainHub.id, 'supervisor');
  type Doc = { type: string; file: string; number?: string; expiresOn?: string; decision: 'approve' | 'reject' | null; reason?: string; uploadedAgoD: number };
  const plan: Record<string, Doc[]> = {
    rider: [
      { type: 'driver_licence', file: 'sample-driver-licence.jpg', number: 'DL-DEMO-0131', expiresOn: dayFrom(730), decision: 'approve', uploadedAgoD: 40 },
      { type: 'vehicle_insurance', file: 'sample-vehicle-insurance.jpg', number: 'INS-DEMO-4821', expiresOn: dayFrom(20), decision: 'approve', uploadedAgoD: 40 },
      { type: 'id_card', file: 'sample-id-card.jpg', decision: 'approve', uploadedAgoD: 40 },
    ],
    'rider.two': [
      { type: 'id_card', file: 'sample-id-card.jpg', decision: 'approve', uploadedAgoD: 30 },
      { type: 'driver_licence', file: 'sample-driver-licence.jpg', number: 'DL-DEMO-0132', expiresOn: dayFrom(400), decision: null, uploadedAgoD: 2 },
      { type: 'vehicle_insurance', file: 'sample-vehicle-insurance.jpg', number: 'INS-DEMO-0132', expiresOn: dayFrom(200), decision: 'reject', reason: 'The photo is blurred: send a clear picture of the whole page.', uploadedAgoD: 6 },
    ],
    // `rider.maluku` has none: the empty state ("add documents").
  };
  let made = 0;
  for (const [key, docs] of Object.entries(plan)) {
    const rider = ctx.users.get(key)!;
    // A rider who has any document (a tester's too) is left as it is.
    if (await repo.count({ where: { riderId: rider.id } })) continue;
    for (const d of docs) {
      const saved = await files.save(rider.id, specimen(d.file), ctx.images.base);
      const uploaded = new Date(Date.now() - d.uploadedAgoD * D);
      const view = await compliance.upload(rider.id, { type: d.type, number: d.number, expiresOn: d.expiresOn, fileId: saved.id }, uploaded);
      let reviewedAt: Date | null = null;
      if (d.decision) {
        reviewedAt = new Date(uploaded.getTime() + 20 * H);
        await compliance.review(reviewer, view.id, d.decision, d.reason, reviewedAt);
      }
      await q(ctx, 'UPDATE rider_documents SET createdAt = ?, updatedAt = ? WHERE id = ?', [uploaded, reviewedAt ?? uploaded, view.id]);
      if (reviewedAt) {
        // The notice `review` wrote ("Document approved / rejected") is dated to the decision.
        await q(ctx, "UPDATE notifications SET createdAt = ? WHERE userId = ? AND title LIKE 'Document %' AND createdAt >= ?", [reviewedAt, rider.id, new Date(ctx.startedAt.getTime() - MIN)]);
      }
      made++;
    }
  }
  return made;
}

// ── GAP-B3 shift history ────────────────────────────────────────────────────────────

/** Kinshasa is UTC+1 all year. */
const KINSHASA_MS = H;

/** The last `n` working days (Monday to Saturday, Kinshasa calendar) before today, newest first, as UTC midnights of those local days. */
function workingDays(n: number): Date[] {
  const out: Date[] = [];
  const today = new Date(Date.now() + KINSHASA_MS);
  const base = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  for (let back = 1; out.length < n && back < 20; back++) {
    const day = new Date(base - back * D);
    if (day.getUTCDay() === 0) continue; // Sunday
    out.push(day);
  }
  return out;
}

/** A local Kinshasa wall-clock time on a local day, as the instant. */
const localAt = (localMidnightUtc: Date, hour: number, minute: number): Date => new Date(localMidnightUtc.getTime() + (hour * 60 + minute) * MIN - KINSHASA_MS);

async function shifts(ctx: DemoCtx): Promise<number> {
  const repo = ctx.ds.getRepository(RiderShift);
  const todayUtc = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()));
  const days = workingDays(6);
  let made = 0;
  for (const key of ['rider', 'rider.two', 'rider.maluku']) {
    const rider = ctx.users.get(key)!;
    const hubId = (await ctx.ds.getRepository(User).findOne({ where: { id: rider.id }, select: { id: true, hubId: true } }))?.hubId ?? (key === 'rider.maluku' ? ctx.demoHub.id : ctx.mainHub.id);
    // A rider who already has history (an earlier run, or real shifts) is left as it is.
    const old = await repo.createQueryBuilder('s').where('s.riderId = :id AND s.startedAt < :t', { id: rider.id, t: todayUtc }).getCount();
    if (old >= 3) continue;
    const mine = key === 'rider.maluku' ? days.slice(0, 3) : days;
    for (const [i, day] of mine.entries()) {
      const salt = day.toISOString();
      let startedAt: Date;
      let endedAt: Date;
      let breakMinutes: number;
      let endReason: 'rider' | 'auto' = 'rider';
      if (key === 'rider') {
        startedAt = localAt(day, 7, 40 + Math.floor(unit(rider.id, salt) * 26));
        endedAt = localAt(day, 17, Math.floor(unit(rider.id, `${salt}e`) * 41));
        breakMinutes = 40 + Math.floor(unit(rider.id, `${salt}b`) * 16);
      } else if (key === 'rider.two') {
        startedAt = localAt(day, 8, 30);
        endedAt = localAt(day, 18, 10);
        breakMinutes = 30;
      } else if (i === mine.length - 1) {
        // The oldest: the rider forgot to clock out and the server closed it after 16 hours.
        startedAt = localAt(day, 7, 50);
        endedAt = new Date(startedAt.getTime() + 16 * H);
        breakMinutes = 0;
        endReason = 'auto';
      } else {
        startedAt = localAt(day, 8, 0);
        endedAt = localAt(day, 16, 30);
        breakMinutes = 35;
      }
      const row = await repo.save(repo.create({ riderId: rider.id, hubId, openRiderId: null, startedAt, endedAt, breakMinutes, breakStartedAt: null, endReason }));
      await q(ctx, 'UPDATE rider_shifts SET createdAt = ? WHERE id = ?', [startedAt, row.id]);
      made++;
    }
  }
  return made;
}

// ── GAP-B4 payout numbers ───────────────────────────────────────────────────────────

async function payoutNumbers(ctx: DemoCtx): Promise<number> {
  const two = ctx.users.get('rider.two')!;
  const users = ctx.ds.getRepository(User);
  const row = await users.findOne({ where: { id: two.id } });
  // A tester's own number is never replaced. The network is the prefix guess for 090; pawaPay is not asked (it would predict live).
  if (!row || row.payoutPhone) return 0;
  const at = new Date(Date.now() - 15 * D);
  await users.update({ id: two.id }, { payoutPhone: PAYOUT_PHONE_TWO, payoutOperator: PAYOUT_PROVIDER, payoutUpdatedAt: at });
  const audit = ctx.ds.getRepository(AuditLog);
  const line = await audit.save(
    audit.create({ actor: two.name, role: 'rider', action: 'rider.payout_account.updated', entity: 'rider_earning', entityId: two.id, detail: `${two.name} · ${maskPhone(PAYOUT_PHONE_TWO)} (${OPERATOR_LABELS.AFRICELL_COD})` }),
  );
  await q(ctx, 'UPDATE audit_logs SET createdAt = ? WHERE id = ?', [at, line.id]);
  return 1;
}

// ── GAP-B5 payouts ──────────────────────────────────────────────────────────────────

const newReference = (at: Date, salt: string): string => `RP-${String(at.getTime()).slice(-6)}${String(100 + Math.floor(unit(salt) * 900))}`;

async function riderPayouts(ctx: DemoCtx): Promise<{ paid: number; failed: number }> {
  const payouts = ctx.ds.getRepository(RiderPayout);
  const earnings = ctx.ds.getRepository(RiderEarning);
  const audit = ctx.ds.getRepository(AuditLog);
  const finance = ctx.users.get('admin.finance')!;
  const two = ctx.users.get('rider.two')!;
  const rider = ctx.users.get('rider')!;
  const dated = async (action: string, entityId: string, detail: string, actor: { name: string; role: string }, when: Date) => {
    const row = await audit.save(audit.create({ actor: actor.name, role: actor.role, action, entity: 'rider_earning', entityId, detail }));
    await q(ctx, 'UPDATE audit_logs SET createdAt = ? WHERE id = ?', [when, row.id]);
  };
  const out = { paid: 0, failed: 0 };

  // 1. Paid by mobile money (rider.two): last week's lines, already paid by hand in the milestone, now carry the payout that settled them.
  if (!(await payouts.count({ where: { riderId: two.id } }))) {
    const paidLines = (await earnings.find({ where: { riderId: two.id, status: 'paid', payoutId: IsNull() } })).filter((l) => /^MP-/.test(l.paidRef ?? '') && !l.adjustsId && l.amountUsd > 0);
    const newest = paidLines.reduce((m, l) => Math.max(m, l.periodStart.getTime()), 0);
    const lines = paidLines.filter((l) => l.periodStart.getTime() === newest);
    if (lines.length) {
      const total = Math.round(lines.reduce((s, l) => s + l.amountUsd, 0) * 100) / 100;
      const paidAt = lines.reduce((m, l) => (l.paidAt && l.paidAt > m ? l.paidAt : m), lines[0].paidAt ?? new Date());
      const receipt = lines[0].paidRef as string;
      const createdAt = new Date(paidAt.getTime() - 3 * MIN);
      const saved = await payouts.save(
        payouts.create({
          riderId: two.id,
          reference: newReference(createdAt, two.id),
          amountUsd: total,
          lineIds: JSON.stringify(lines.map((l) => l.id)),
          lineCount: lines.length,
          phone: PAYOUT_PHONE_TWO,
          provider: PAYOUT_PROVIDER,
          providerRef: null,
          receiptRef: receipt,
          status: 'paid',
          failureReason: null,
          createdBy: finance.id,
          paidAt,
        }),
      );
      await q(ctx, 'UPDATE rider_payouts SET providerRef = ?, createdAt = ?, updatedAt = ? WHERE id = ?', [saved.id, createdAt, paidAt, saved.id]);
      await q(ctx, `UPDATE rider_earnings SET payoutId = ? WHERE id IN (${lines.map(() => '?').join(',')})`, [saved.id, ...lines.map((l) => l.id)]);
      await dated('rider.pay.mobile_money', saved.id, `${saved.reference} · ${lines.length} line(s) · $${fixed2(total)}`, finance, createdAt);
      await dated('rider.pay.paid', saved.id, `${lines.length} line(s) · $${fixed2(total)} · ref ${receipt}`, { name: 'pawaPay', role: 'system' }, paidAt);
      out.paid++;
    } else log('! no paid line of Demo Rider Two to settle by mobile money: the paid payout was skipped.');
  }

  // 2. Failed (rider): approved lines whose payout failed; they stay approved (finance can pay again or by hand).
  if (!(await payouts.count({ where: { riderId: rider.id } }))) {
    const now = Date.now();
    const pending = (await earnings.find({ where: { riderId: rider.id, status: 'pending' }, order: { earnedAt: 'ASC' } })).filter((l) => !l.adjustsId && l.amountUsd > 0);
    // Older than a day when there are such lines (an old clock), otherwise anything that was earned before the approval of 5 hours ago.
    let lines = pending.filter((l) => l.earnedAt.getTime() < now - 24 * H);
    if (!lines.length) lines = pending.filter((l) => l.earnedAt.getTime() < now - 6 * H);
    lines = lines.slice(0, 4); // a few lines fail; the rest of the week stays pending
    if (lines.length) {
      const approvedAt = new Date(now - 5 * H);
      const createdAt = new Date(now - 4 * H);
      const total = Math.round(lines.reduce((s, l) => s + l.amountUsd, 0) * 100) / 100;
      const ids = lines.map((l) => l.id);
      await q(ctx, `UPDATE rider_earnings SET status = 'approved', approvedAt = ?, approvedById = ?, payoutNote = ? WHERE id IN (${ids.map(() => '?').join(',')}) AND status = 'pending'`, [approvedAt, finance.id, PAYOUT_FAILURE, ...ids]);
      const saved = await payouts.save(
        payouts.create({
          riderId: rider.id,
          reference: newReference(createdAt, rider.id),
          amountUsd: total,
          lineIds: JSON.stringify(ids),
          lineCount: lines.length,
          phone: PAYOUT_PHONE_RIDER,
          provider: PAYOUT_PROVIDER,
          providerRef: null,
          receiptRef: null,
          status: 'failed',
          failureReason: PAYOUT_FAILURE,
          createdBy: finance.id,
          paidAt: null,
        }),
      );
      await q(ctx, 'UPDATE rider_payouts SET providerRef = ?, createdAt = ?, updatedAt = ? WHERE id = ?', [saved.id, createdAt, new Date(createdAt.getTime() + MIN), saved.id]);
      await dated('rider.pay.approved', ids[0], `${lines.length} line(s) · $${fixed2(total)}`, finance, approvedAt);
      await dated('rider.pay.mobile_money', saved.id, `${saved.reference} · ${lines.length} line(s) · $${fixed2(total)}`, finance, createdAt);
      await dated('rider.pay.failed', saved.id, `${saved.reference} · ${PAYOUT_FAILURE}`, { name: 'pawaPay', role: 'system' }, new Date(createdAt.getTime() + MIN));
      // The notice finance gets (only the demo finance account: `toAdmins` would reach every real finance admin).
      const notice = await ctx.app
        .get(NotificationsService)
        .toUser(finance.id, { title: 'Rider payout failed', body: `${saved.reference} · ${rider.name}: ${PAYOUT_FAILURE.replace(/[.\s]+$/, '')}. The lines are back to approved.`, type: 'rider_pay', entityId: saved.id })
        .catch(() => null);
      if (notice) await q(ctx, 'UPDATE notifications SET createdAt = ? WHERE id = ?', [new Date(createdAt.getTime() + MIN), notice.id]);
      out.failed++;
    } else log('! no pending line of Demo Rider old enough to approve: the failed payout was skipped.');
  }
  return out;
}

// ── GAP-B6 clawback ─────────────────────────────────────────────────────────────────

async function clawback(ctx: DemoCtx): Promise<number> {
  const earnings = ctx.ds.getRepository(RiderEarning);
  const two = ctx.users.get('rider.two')!;
  const finance = ctx.users.get('admin.finance')!;
  // A rider who has an adjustment line already (made by an earlier run, or by the live hook) is left as it is.
  if (await earnings.count({ where: { riderId: two.id, adjustsId: Not(IsNull()) } })) return 0;

  const paid = (await earnings.find({ where: { riderId: two.id, status: 'paid', basis: 'delivery', adjustsId: IsNull() }, order: { earnedAt: 'DESC' } })).filter((l) => l.amountUsd > 0);
  let orig: RiderEarning | null = null;
  for (const l of paid) {
    const task: { orderId: string }[] = await q(ctx, 'SELECT orderId FROM delivery_tasks WHERE id = ?', [l.taskId]);
    if (!task[0]) continue;
    const legs: { n: number }[] = await q(
      ctx,
      `SELECT COUNT(*) AS n FROM delivery_tasks WHERE orderId = ? AND status = 'delivered' AND kind IN (${CUSTOMER_KINDS.map(() => '?').join(',')}) AND disputeId IS NULL AND replacementId IS NULL AND exchangeId IS NULL`,
      [task[0].orderId, ...CUSTOMER_KINDS],
    );
    if (Number(legs[0]?.n) === 1) {
      orig = l;
      break;
    }
  }
  if (!orig) {
    log('! no paid delivery line of Demo Rider Two on a single delivered leg: the clawback was skipped.');
    return 0;
  }
  const task = await ctx.ds.getRepository(DeliveryTask).findOne({ where: { id: orig.taskId } });
  if (!task) return 0;
  // The real call: it writes the `voided` trace row (meta.reversal) and, when incentives are on, the live hook writes the adjustment itself.
  await ctx.app.get(LogisticsService).reverseDelivered(task.orderId, CLAWBACK_REASON, { id: finance.id, role: finance.role });
  const voided = (await ctx.ds.getRepository(DeliveryTaskEvent).find({ where: { taskId: task.id, type: 'voided' }, order: { at: 'DESC' } })).find((e) => (e.meta ?? '').includes('"reversal":true'));
  if (!voided) return 0;

  const zone = (await ctx.app.get(HubOpsSettingsService).ops(ctx.mainHub.id)).timezone || DEFAULT_HUB_OPS.timezone;
  const current = periodOf(new Date(), zone);
  // Two hours ago, but never before the first hour of the current pay week (the adjustment then belongs to it by its own date).
  const when = new Date(Math.min(Date.now(), Math.max(Date.now() - 2 * H, current.start.getTime() + H)));
  await q(ctx, 'UPDATE delivery_task_events SET at = ? WHERE id = ?', [when, voided.id]);

  let adjustment = await earnings.findOne({ where: { adjustsId: orig.id } });
  if (!adjustment) {
    adjustment = await earnings.save(
      earnings.create({
        riderId: orig.riderId,
        hubId: orig.hubId ?? null,
        traceEventId: voided.id,
        taskId: orig.taskId,
        orderReference: orig.orderReference,
        kind: orig.kind,
        basis: orig.basis,
        parcels: -orig.parcels,
        codes: null,
        rateUsd: orig.rateUsd,
        amountUsd: -orig.amountUsd,
        status: 'pending',
        periodStart: current.start,
        periodEnd: current.end,
        earnedAt: when,
        adjustsId: orig.id,
        adjustReason: CLAWBACK_REASON,
      }),
    );
    const audit = ctx.ds.getRepository(AuditLog);
    const line = await audit.save(
      audit.create({ actor: 'System', role: 'system', action: 'rider.earning.adjusted', entity: 'rider_earning', entityId: adjustment.id, detail: `${orig.orderReference} · $${fixed2(Math.abs(orig.amountUsd))} · ${CLAWBACK_REASON}`.slice(0, 1000) }),
    );
    await q(ctx, 'UPDATE audit_logs SET createdAt = ? WHERE id = ?', [when, line.id]);
    const notice = await ctx.app
      .get(NotificationsService)
      .toUser(two.id, { title: 'Incentive adjusted', body: `$${fixed2(Math.abs(orig.amountUsd))} will be deducted from your next payment: the delivery of ${orig.orderReference} was reversed.`, type: 'earnings', extra: { view: 'earnings' } })
      .catch(() => null);
    if (notice) await q(ctx, 'UPDATE notifications SET createdAt = ? WHERE id = ?', [when, notice.id]);
  }
  await q(ctx, 'UPDATE rider_earnings SET createdAt = ?, earnedAt = ? WHERE id = ?', [when, when, adjustment.id]);
  return 1;
}

// ── GAP-B7 tickets ──────────────────────────────────────────────────────────────────

async function riderTickets(ctx: DemoCtx): Promise<number> {
  const support = ctx.app.get(SupportService);
  const repo = ctx.ds.getRepository(SupportTicket);
  const agentUser = ctx.users.get('admin.support')!;
  const agent = { id: agentUser.id, name: agentUser.name, role: agentUser.role as string };
  let made = 0;
  const open = async (key: string, subject: string, message: string, category: string, orderId: string | null, answer: string, status: 'open' | 'closed', agoH: number) => {
    const u = ctx.users.get(key)!;
    if (await repo.findOne({ where: { userId: u.id, subject } })) return;
    const t = await support.open({ id: u.id, name: u.name, role: u.role }, { subject, message, category, ...(orderId ? { orderId } : {}) });
    await support.reply(t.id, agent, answer);
    // An answered ticket is `pending`; the first one is still open for the rider's next move (set directly: no "reopened" notice).
    if (status === 'closed') await support.setStatus(t.id, 'closed');
    else await q(ctx, "UPDATE support_tickets SET status = 'open' WHERE id = ?", [t.id]);
    // Date the whole thread: the opening message at `agoH` ago, the rest as it was written.
    const sec = Math.round((new Date(t.createdAt).getTime() - (Date.now() - agoH * H)) / 1000);
    await q(ctx, 'UPDATE support_tickets SET createdAt = DATE_SUB(createdAt, INTERVAL ? SECOND), updatedAt = DATE_SUB(updatedAt, INTERVAL ? SECOND) WHERE id = ?', [sec, sec, t.id]);
    await q(ctx, 'UPDATE support_messages SET createdAt = DATE_SUB(createdAt, INTERVAL ? SECOND) WHERE ticketId = ?', [sec, t.id]);
    await q(ctx, 'UPDATE notifications SET createdAt = DATE_SUB(createdAt, INTERVAL ? SECOND) WHERE entityId = ?', [sec, t.id]);
    made++;
  };
  // The failed-attempt order of reviewer.4 (ceramic plates): a rider who carried it may link it.
  const reviewer = ctx.users.get('reviewer.4')!;
  const plates = ctx.products.get('MK-PLT')!;
  const rider = ctx.users.get('rider')!;
  const rows: { id: string }[] = await q(
    ctx,
    'SELECT DISTINCT o.id, o.createdAt FROM orders o JOIN order_items i ON i.orderId = o.id JOIN delivery_tasks t ON t.orderId = o.id WHERE o.customerId = ? AND i.productId = ? AND t.riderId = ? AND t.kind = ? ORDER BY o.createdAt DESC LIMIT 1',
    [reviewer.id, plates.id, rider.id, 'delivery'],
  );
  await open(
    'rider',
    'Customer did not answer twice',
    "I went twice to the address in Kintambo, the customer's phone is off. What should I do with the parcel?",
    'delivery',
    rows[0]?.id ?? null,
    'Bring it back to the warehouse today; we call the customer and plan attempt 2.',
    'open',
    28,
  );
  await open('rider.two', 'Bag strap broken', 'The strap of my delivery bag broke this morning.', 'equipment', null, 'Pick up a new bag at the desk, it is ready under your name.', 'closed', 5 * 24);
  return made;
}
