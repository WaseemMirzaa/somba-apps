import { readFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { DeliveryProof, DeliveryTask, Dispute, Order, TransferRun, User } from '../entities';
import type { Actor } from '../../logistics/logistics.service';
import { ParcelsService } from '../../logistics/parcels.service';
import { RunsService } from '../../logistics/runs.service';
import { DeliveryProofService } from '../../delivery-proof/delivery-proof.service';
import { DisputesService } from '../../disputes/disputes.service';
import { WalletService } from '../../wallet/wallet.service';
import { log } from './demo-common';
import type { DemoCtx } from './demo-ctx';
import { stampLines, stampTask } from './demo-flow';
import type { Moments } from './demo-flow';
import { IMAGES_DIR } from './demo-images';
import { openReturn, viewerOf } from './demo-commerce';
import type { OrderSpec, Scenario } from './demo-commerce';

/**
 * Orders that cross from Entrepôt Kinshasa to the demo warehouse (Entrepôt Maluku (démo)) and what the transfer RUNS do with them
 * (docs: R8 seed plan, GAP-A1 and GAP-A4). Every step goes through the real services (`RunsService`, `ParcelsService`,
 * `DeliveryProofService`, `DisputesService`), so the audit lines, the notices and the trace rows are the ones the apps write.
 *
 *   M1  delivered through a CLOSED run (TR-a), with a proof of delivery and a return on its way back (a `return_transfer` leg
 *       waiting at Maluku, no run yet)
 *   M2  a run ON THE ROAD (TR-b): the Maluku desk receives it live
 *   M3  a PLANNED run with no driver (TR-c): the Kinshasa supervisor assigns, the driver scans, the desk dispatches, live
 *   M4  no run at all: the transfer leg waits at Kinshasa, which is a run proposal ("Create run" live)
 *
 * All four are wallet orders, found again by their lines like every other spec; every step of a hook checks what exists first.
 */

const H = 3_600_000;
const MIN = 60_000;

/** The demo warehouse's people and riders, as the services want them. */
const actorOf = (u: User, hubId: string, tier: string): Actor => ({ id: u.id, role: u.role, name: u.name, hubId, tier });
const senderOf = (ctx: DemoCtx): Actor => actorOf(ctx.users.get('warehouse.supervisor')!, ctx.mainHub.id, 'supervisor');
const receiverOf = (ctx: DemoCtx): Actor => actorOf(ctx.users.get('warehouse.maluku')!, ctx.demoHub.id, 'supervisor');

/** A dated credit that pays for a new order (only runs when the order is new, so a second run adds nothing). */
const funded =
  (amount: number) =>
  async (c: { ctx: DemoCtx; user: User; spec: OrderSpec }): Promise<void> => {
    const tx = await c.ctx.app.get(WalletService).topUp(c.user.id, amount, 'airtel_money');
    await c.ctx.ds.query('UPDATE wallet_transactions SET createdAt = ? WHERE id = ?', [new Date(Date.now() - (c.spec.placedAgoH + 6) * H), tx.id]);
  };

/** The order's transfer leg out of Entrepôt Kinshasa (one seller per order here, so one leg). */
async function transferLeg(c: Scenario): Promise<DeliveryTask | null> {
  return c.ctx.ds.getRepository(DeliveryTask).findOne({ where: { orderId: c.order.id, kind: 'transfer', fromHubId: c.ctx.mainHub.id } });
}

/** The rider scans every box of the leg on a stage, one by one (a camera read), as the rider app does. */
async function scanBoxes(ctx: DemoCtx, taskId: string, riderId: string, stage: 'pickup' | 'dropoff'): Promise<void> {
  const parcels = ctx.app.get(ParcelsService);
  const task = (await ctx.ds.getRepository(DeliveryTask).findOne({ where: { id: taskId } }))!;
  for (const p of (await parcels.checklist(task)).parcels) {
    if (stage === 'pickup' ? p.pickupScannedAt : p.dropoffScannedAt) continue;
    await parcels.riderScan(riderId, { taskId, code: p.code, stage });
  }
}

type RunStep = 'planned' | 'road' | 'closed';

/**
 * Group the order's transfer leg into a run and take it as far as `upTo`. The run reference is the platform counter's next one.
 * A leg that is already in a run (an earlier seed run, or a tester) is left alone, which is what makes a second run a no-op.
 */
async function runFor(c: Scenario, upTo: RunStep): Promise<void> {
  const { ctx } = c;
  const leg = await transferLeg(c);
  if (!leg) {
    log(`! order ${c.order.reference}: no transfer leg out of Entrepôt Kinshasa (is it cancelled?): no run made`);
    return;
  }
  if (leg.runId) return;
  const runs = ctx.app.get(RunsService);
  const rider = ctx.users.get('rider.maluku')!;
  const sender = senderOf(ctx);
  const receiver = receiverOf(ctx);
  const run = await runs.create(sender, { toHubId: ctx.demoHub.id, taskIds: [leg.id] });
  if (upTo === 'planned') return;
  await runs.assign(sender, { runId: run.id, riderId: rider.id });
  await scanBoxes(ctx, leg.id, rider.id, 'pickup');
  await runs.dispatch(sender, { runId: run.id });
  await runs.markInTransit(run.id, rider.id);
  if (upTo === 'road') return;
  await scanBoxes(ctx, leg.id, rider.id, 'dropoff');
  await runs.receive(receiver, { runId: run.id });
  await runs.close(receiver, { runId: run.id });
}

// ─────────────────────────────────────────────────────────────────────────────────
// M1: delivered at Maluku, proof of delivery, a return on its way back
// ─────────────────────────────────────────────────────────────────────────────────

const M1_RETURN_REASON = 'Ordered two bags by mistake, one is enough.';

/** The delivery leg of M1, once the run is closed: out for delivery and handed over with the customer's code (the real Driver walk). */
async function deliverM1(c: Scenario): Promise<DeliveryTask | null> {
  const repo = c.ctx.ds.getRepository(DeliveryTask);
  const find = () => repo.findOne({ where: { orderId: c.order.id, kind: 'delivery' }, order: { createdAt: 'DESC' } });
  let leg = await find();
  if (!leg) return null;
  if (leg.status !== 'delivered') {
    await c.driver.drive(c.order.id, 'delivered');
    leg = await find();
  }
  return leg;
}

/** A photo and the customer's signature on the delivery (allowed for 30 minutes after the handover, which holds inside this hook). */
async function proofM1(c: Scenario, leg: DeliveryTask): Promise<void> {
  const { ctx } = c;
  if (await ctx.ds.getRepository(DeliveryProof).findOne({ where: { taskId: leg.id } })) return;
  if (leg.status !== 'delivered' || !leg.riderId) return;
  const photo = readFileSync(join(IMAGES_DIR, 'MK-COF-1.jpg'));
  const signature = readFileSync(join(__dirname, '..', '..', '..', '..', 'deploy', 'demo', 'kyc', 'sample-signature.png'));
  await ctx.app.get(DeliveryProofService).attach(leg.riderId, leg.id, { photo, signature });
}

/**
 * The customer returns one bag: support approves, the Maluku rider collects it and the Maluku desk scans it in. It is NOT graded: the
 * goods wait at Maluku for the `return_transfer` leg back to Entrepôt Kinshasa (desk tab "Return transfer", run proposals at Maluku).
 */
async function returnM1(c: Scenario): Promise<void> {
  const { ctx } = c;
  const disputes = ctx.app.get(DisputesService);
  const repo = ctx.ds.getRepository(Dispute);
  const d = await openReturn(c, 'MK-COF', M1_RETURN_REASON, 'changed_mind');
  if (d.status === 'open' && d.stage === 'awaiting_support') await disputes.adminDecideReturn(viewerOf(c, 'admin.support'), d.id, true, '');
  const fresh = (await repo.findOne({ where: { id: d.id } }))!;
  if (fresh.status === 'open' && fresh.stage === 'pickup') await c.driver.driveSideLegs({ disputeId: d.id }, 'done', 1);
}

// ─────────────────────────────────────────────────────────────────────────────────
// Dating: the services stamp "now"; the legs, the runs and the notices are moved to a believable week
// ─────────────────────────────────────────────────────────────────────────────────

const ago = (hours: number) => new Date(Date.now() - hours * H);

/** The moments of one order's legs, in hours ago. A leg that does not carry a column yet (not received, not delivered) is not given it. */
interface Plan {
  ready: number;
  picked: number;
  atHub: number;
  /** When the transfer leg left Kinshasa (null: still waiting there). */
  sent: number | null;
  /** When the transfer leg arrived at Maluku (null: not yet). */
  arrived: number | null;
  /** The delivery leg: collected, delivered (hours ago). */
  out?: number;
  delivered?: number;
}

const PLANS: Record<'M1' | 'M2' | 'M3' | 'M4', Plan> = {
  M1: { ready: 96, picked: 94, atHub: 90, sent: 76, arrived: 62, out: 52, delivered: 50 },
  M2: { ready: 28, picked: 26, atHub: 21, sent: 14, arrived: null },
  M3: { ready: 18.5, picked: 17, atHub: 14, sent: null, arrived: null },
  M4: { ready: 7, picked: 5.5, atHub: 3.5, sent: null, arrived: null },
};

/** Only the columns the leg really has (a row never gets a moment it did not reach), as `stampTask` skips what is missing. */
const only = (t: DeliveryTask, m: Moments): Moments => ({
  ...(m.createdAt ? { createdAt: m.createdAt } : {}),
  ...(m.readyAt && t.readyAt ? { readyAt: m.readyAt } : {}),
  ...(m.receivedAt && t.receivedAt ? { receivedAt: m.receivedAt } : {}),
  ...(m.pickedUpAt && t.pickedUpAt ? { pickedUpAt: m.pickedUpAt } : {}),
  ...(m.deliveredAt && t.deliveredAt ? { deliveredAt: m.deliveredAt } : {}),
});

/** Spread rows (oldest first) evenly between two moments, keeping their order. */
async function spread(ds: DataSource, table: 'notifications' | 'audit_logs', rows: { id: string }[], from: number, to: number): Promise<void> {
  const step = rows.length > 1 ? (to - from) / (rows.length - 1) : 0;
  for (const [i, r] of rows.entries()) await ds.query(`UPDATE ${table} SET createdAt = ? WHERE id = ?`, [new Date(from + Math.round(step * i)), r.id]);
}

async function dateOrder(c: Scenario, key: keyof typeof PLANS): Promise<void> {
  const { ds } = c.ctx;
  const plan = PLANS[key];
  const order = (await ds.getRepository(Order).findOne({ where: { id: c.order.id } }))!;
  const tasks = (await ds.getRepository(DeliveryTask).find({ where: { orderId: order.id }, order: { createdAt: 'ASC' } })).filter((t) => !t.disputeId && !t.replacementId && !t.exchangeId);
  for (const t of tasks) {
    if (t.kind === 'pickup')
      await stampTask(ds, t.id, only(t, { readyAt: ago(plan.ready), pickedUpAt: ago(plan.picked), receivedAt: ago(plan.atHub), deliveredAt: ago(plan.atHub) }));
    else if (t.kind === 'transfer')
      await stampTask(
        ds,
        t.id,
        only(t, {
          createdAt: ago(plan.atHub),
          ...(plan.sent !== null ? { pickedUpAt: ago(plan.sent) } : {}),
          ...(plan.arrived !== null ? { receivedAt: ago(plan.arrived), deliveredAt: ago(plan.arrived) } : {}),
        }),
      );
    else if (t.kind === 'delivery' && plan.out !== undefined && plan.arrived !== null)
      await stampTask(ds, t.id, only(t, { createdAt: ago(plan.arrived), pickedUpAt: ago(plan.out), ...(plan.delivered !== undefined ? { deliveredAt: ago(plan.delivered) } : {}) }));
  }
  for (const sellerId of new Set((order.items ?? []).map((i) => i.sellerId).filter((x): x is string => !!x)))
    await stampLines(ds, order.id, sellerId, { readyAt: ago(plan.ready), receivedAt: ago(plan.atHub), ...(plan.delivered !== undefined ? { deliveredAt: ago(plan.delivered) } : {}) });
  const end = ago(plan.delivered ?? plan.sent ?? plan.atHub);
  await ds.query('UPDATE orders SET updatedAt = ? WHERE id = ?', [end, order.id]);

  // The customer's notices and the audit lines of the order and its legs read in order across its life, not all at the moment it was placed.
  const ids = [order.id, ...tasks.map((t) => t.id)];
  const ph = ids.map(() => '?').join(',');
  const from = order.createdAt.getTime() + 2 * MIN;
  const to = Math.max(from, end.getTime());
  await spread(ds, 'notifications', await ds.query(`SELECT id FROM notifications WHERE userId = ? AND entityId IN (${ph}) ORDER BY createdAt ASC, id ASC`, [order.customerId, ...ids]), from, to);
  await spread(ds, 'audit_logs', await ds.query(`SELECT id FROM audit_logs WHERE entityId IN (${ph}) ORDER BY createdAt ASC, id ASC`, ids), from, to);
}

/** `transfer_runs` is not moved with the order: its moments follow its leg (the run is made after the leg, a driver takes it, it arrives, it closes). */
async function dateRun(c: Scenario, closed: boolean): Promise<void> {
  const { ds } = c.ctx;
  const leg = await transferLeg(c);
  if (!leg?.runId) return;
  const created = new Date(leg.createdAt.getTime() + 10 * MIN);
  const sent = leg.pickedUpAt ?? null;
  const end = closed ? (leg.deliveredAt ?? leg.receivedAt ?? null) : null;
  const last = end ?? sent ?? created;
  await ds
    .getRepository(TransferRun)
    .update({ id: leg.runId }, { createdAt: created, dispatchedAt: sent, inTransitAt: sent, arrivedAt: end, closedAt: end, updatedAt: last });
  // The run's audit lines and the notices it sent (to the driver, to the receiving desk) get the moment of the step they belong to.
  const at: Record<string, Date | null> = {
    'run.created': created,
    'run.assigned': new Date(created.getTime() + 5 * MIN),
    'run.dispatched': sent,
    'run.received': end,
    'run.closed': end,
  };
  for (const [action, when] of Object.entries(at)) if (when) await ds.query('UPDATE audit_logs SET createdAt = ? WHERE entityId = ? AND action = ?', [when, leg.runId, action]);
  if (sent) await ds.query("UPDATE notifications SET createdAt = ? WHERE entityId = ? AND title = 'Transfer run on its way'", [sent, leg.runId]);
  await ds.query("UPDATE notifications SET createdAt = ? WHERE entityId = ? AND title = 'Transfer run assigned'", [new Date(created.getTime() + 5 * MIN), leg.runId]);
}

/** M1's return: its legs and the case were put 26 hours back by the commerce seed; the collection and the scan-in at Maluku are spread after the request. */
async function dateReturn(c: Scenario): Promise<void> {
  const { ds } = c.ctx;
  const d = await ds.getRepository(Dispute).findOne({ where: { orderId: c.order.id, type: 'return' } });
  if (!d) return;
  const legs = await ds.getRepository(DeliveryTask).find({ where: { disputeId: d.id }, order: { createdAt: 'ASC' } });
  for (const t of legs) {
    if (t.kind === 'return_pickup') await stampTask(ds, t.id, only(t, { createdAt: ago(25), pickedUpAt: ago(23), receivedAt: ago(20), deliveredAt: ago(20) }));
    else if (t.kind === 'return_transfer') await stampTask(ds, t.id, { createdAt: ago(20) });
  }
  await ds.query('UPDATE disputes SET receivedAt = ? WHERE id = ? AND receivedAt IS NOT NULL', [ago(20), d.id]);
}

// ─────────────────────────────────────────────────────────────────────────────────
// The specs
// ─────────────────────────────────────────────────────────────────────────────────

/** The four orders (see the top of the file). Added to the list `seedCommerce` walks, after `customerSpecs()`. */
export function transferSpecs(): OrderSpec[] {
  return [
    {
      key: 'M1',
      customer: 'customer.full',
      lines: [{ sku: 'MK-COF', qty: 2 }],
      address: 'maluku',
      stage: 'at_hub',
      placedAgoH: 100,
      deliveredAgoH: 50,
      caseAgoH: 26,
      before: funded(60),
      after: async (c) => {
        await runFor(c, 'closed');
        const leg = await deliverM1(c);
        if (leg) await proofM1(c, leg);
        await returnM1(c);
      },
      afterBackdate: async (c) => {
        await dateOrder(c, 'M1');
        await dateRun(c, true);
        await dateReturn(c);
        const proof = await c.ctx.ds.getRepository(DeliveryProof).findOne({ where: { orderId: c.order.id } });
        if (proof) {
          const when = ago(PLANS.M1.delivered!);
          await c.ctx.ds.query('UPDATE delivery_proofs SET createdAt = ?, updatedAt = ? WHERE id = ?', [when, when, proof.id]);
        }
      },
    },
    {
      key: 'M2',
      customer: 'customer.full',
      lines: [{ sku: 'MB-TOW', qty: 2 }],
      address: 'maluku',
      stage: 'at_hub',
      placedAgoH: 30,
      before: funded(60),
      after: (c) => runFor(c, 'road'),
      afterBackdate: async (c) => {
        await dateOrder(c, 'M2');
        await dateRun(c, false);
      },
    },
    {
      key: 'M3',
      customer: 'customer.business',
      lines: [{ sku: 'MB-NBK', qty: 20 }],
      address: 'kasongoMaluku',
      stage: 'at_hub',
      placedAgoH: 20,
      before: funded(200),
      after: (c) => runFor(c, 'planned'),
      afterBackdate: async (c) => {
        await dateOrder(c, 'M3');
        await dateRun(c, false);
      },
    },
    {
      key: 'M4',
      customer: 'customer.business',
      lines: [{ sku: 'MC-CHG', qty: 5 }],
      address: 'kasongoMaluku',
      stage: 'at_hub',
      placedAgoH: 8,
      before: funded(100),
      afterBackdate: (c) => dateOrder(c, 'M4'),
    },
  ];
}
