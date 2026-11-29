import { In, IsNull, LessThan } from 'typeorm';
import {
  AuditLog,
  DeliveryTask,
  DeliveryTaskEvent,
  Order,
  RiderEarning,
  RiderShift,
  Seller,
  Setting,
  User,
} from '../entities';
import type { EarningBasis, EarningStatus, Hub } from '../entities';
import { LogisticsService } from '../../logistics/logistics.service';
import type { Actor } from '../../logistics/logistics.service';
import { DeliveryService } from '../../delivery/delivery.service';
import { ParcelsService } from '../../logistics/parcels.service';
import { HubOpsSettingsService } from '../../logistics/hub-ops-settings.service';
import { DEFAULT_HUB_OPS } from '../../logistics/hub-ops-rules';
import { ShiftService } from '../../shifts/shift.service';
import { TraceService } from '../../trace/trace.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { amountOf, codesOf, creditsOf, periodOf } from '../../incentives/incentive-rules';
import { GeoPoint, parseAddressPin } from '../../common/geo/geo';
import { log } from './demo-common';
import type { DemoCtx } from './demo-ctx';
import { signature } from './demo-commerce';
import { stampTask } from './demo-flow';
import { ROUND_KEYS, roundSpecs } from './demo-rider-round';

const MIN = 60_000;
const H = 3_600_000;
const D = 86_400_000;

/** What the demo warehouse pays per parcel (its own override: the platform rates are never touched). */
export const DEMO_RATE_PICKUP_USD = 0.5;
export const DEMO_RATE_DELIVERY_USD = 1;
/** Where the mid-round rider is when the seed ends: Kasa-Vubu, a short ride from stores C and G, 2.8 km from store A, 4.9 km from store B. */
export const ROUND_POSITION: GeoPoint = { lat: -4.3405, lng: 15.3085 };

const q = (ctx: DemoCtx, sql: string, params: unknown[] = []) => ctx.ds.query(sql, params);

/** Small, stable, per-id pseudo random number in [0, 1). */
function unit(id: string, salt = ''): number {
  let h = 2166136261;
  for (const c of id + salt) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 100000) / 100000;
}

const actorOf = (u: User, hubId: string, tier: string): Actor => ({ id: u.id, role: u.role, name: u.name, hubId, tier });

export interface MilestoneReport {
  /** The mid-round rider's bag and the suggestions the seed expects to see. */
  roundBoxes: number;
  trace: { retimed: number; positioned: number; moved: number; reassigned: boolean };
  earnings: { created: number; paid: number; pending: number; voided: number };
}

/**
 * R6 rider milestone, demo side: everything the three new rider features need to be tried, written the way the live code writes
 * it and hung only on demo users, the demo warehouse and demo orders (so `seed:demo:remove` takes it all away).
 *
 *  1. trace    — the rows the real services wrote while the demo walked its orders carry the moment the seed ran; they are
 *                moved to the moments of the legs, given the rider's place, and a second rider shares the week.
 *  2. position — riders get a last position (and the mid-round rider a shift).
 *  3. round    — `rider.two` holds deliveries of three orders and is on the road, ready pickups wait near the last stop.
 *  4. rates    — the demo warehouse's own rates and return-trip rule (platform settings are never changed).
 *  5. earnings — `rider_earnings` lines from those trace rows: last week approved and paid, this week pending, one voided.
 */
export async function seedRiderMilestone(ctx: DemoCtx): Promise<MilestoneReport> {
  const rider = ctx.users.get('rider')!;
  const two = ctx.users.get('rider.two')!;
  const maluku = ctx.users.get('rider.maluku')!;
  const supervisor = ctx.users.get('warehouse.supervisor')!;
  const finance = ctx.users.get('admin.finance')!;

  await demoHubSettings(ctx);
  await startRound(ctx, rider, two, supervisor);

  const demoUserIds = [...ctx.users.values()].map((u) => u.id);
  const orderIds: string[] = (await q(ctx, `SELECT id FROM orders WHERE customerId IN (${demoUserIds.map(() => '?').join(',')})`, demoUserIds)).map((r: { id: string }) => r.id);
  const taskIds: string[] = [];
  for (let i = 0; i < orderIds.length; i += 300) {
    const part = orderIds.slice(i, i + 300);
    for (const r of await q(ctx, `SELECT id FROM delivery_tasks WHERE orderId IN (${part.map(() => '?').join(',')})`, part)) taskIds.push(r.id);
  }

  const moved = await shareTheWeek(ctx, rider, two, taskIds);
  const { retimed, positioned } = await retimeTrace(ctx, taskIds);
  await riderPositions(ctx, rider, two, maluku);
  const roundBoxes = await bagOf(ctx, two);
  const earnings = await seedEarnings(ctx, [rider, two, maluku], finance);

  const settings = await ctx.ds.getRepository(Setting).find({ where: { key: In(['riderIncentivesEnabled', 'riderRatePickupUsd', 'riderRateDeliveryUsd']) } });
  const on = settings.find((s) => s.key === 'riderIncentivesEnabled')?.value === 'true';
  log(`✓ rider milestone: trace ${retimed} leg(s) re-timed, ${positioned} row(s) placed, ${moved.length} leg(s) shared with Demo Rider Two`);
  log(`✓ return trip: Demo Rider Two is mid-round (bag ${roundBoxes}/12, on shift, last stop Kasa-Vubu); ready pickups of stores C, G and A are within 3 km, store B is outside the radius`);
  log(`✓ incentives: ${earnings.created} line(s) added (${earnings.paid} paid, ${earnings.pending} pending, ${earnings.voided} voided) at $${DEMO_RATE_PICKUP_USD.toFixed(2)} a pickup and $${DEMO_RATE_DELIVERY_USD.toFixed(2)} a delivery; the demo warehouse carries the same two rates`);
  log(
    on
      ? '• Rider incentives are ON on this server (the seed never changes the switch): riders see their Earnings card and every new pickup / delivery earns at the rate that applies.'
      : '• Rider incentives are OFF on this server (the seed never changes global settings). To turn them on: Admin > Settings > Rider incentives (switch, and the two per-parcel rates; $0.50 and $1.00 match the seeded lines). While it is off, riders do not see an Earnings card; Admin > Rider pay and the demo lines are there already, and nothing new is credited.',
  );
  return { roundBoxes, trace: { retimed, positioned, moved: moved.length, reassigned: true }, earnings };
}

// ── 4. the demo warehouse's own rules ────────────────────────────────────────────

async function demoHubSettings(ctx: DemoCtx): Promise<void> {
  const ops = ctx.app.get(HubOpsSettingsService);
  const before = await ops.ops(ctx.demoHub.id);
  const patch: Record<string, unknown> = {};
  if (before.autoAssignRule !== 'near_rider') patch.autoAssignRule = 'near_rider';
  if (before.returnTripRadiusKm !== 3) patch.returnTripRadiusKm = 3;
  if (before.ratePickupUsd !== DEMO_RATE_PICKUP_USD) patch.ratePickupUsd = DEMO_RATE_PICKUP_USD;
  if (before.rateDeliveryUsd !== DEMO_RATE_DELIVERY_USD) patch.rateDeliveryUsd = DEMO_RATE_DELIVERY_USD;
  if (!Object.keys(patch).length) return;
  await ops.update({ id: 'demo-seed', role: 'admin', name: 'Demo seed', hubId: null, tier: null } as never, ctx.demoHub.id, patch);
  log(`✓ demo warehouse: auto-assign rule near_rider (radius 3 km), rates $${DEMO_RATE_PICKUP_USD.toFixed(2)} / $${DEMO_RATE_DELIVERY_USD.toFixed(2)} per parcel`);
}

// ── 3. the round of the second rider ─────────────────────────────────────────────

/** The orders the round specs made, by spec key (found again by the customer and the lines, as `seedCommerce` does). */
async function roundOrders(ctx: DemoCtx): Promise<Map<string, Order>> {
  const out = new Map<string, Order>();
  for (const spec of roundSpecs()) {
    const user = ctx.users.get(spec.customer)!;
    const lines = spec.lines.map((l) => ({ productId: ctx.products.get(l.sku)!.id, variant: l.variant ?? 'Default', qty: l.qty ?? 1 }));
    const sig = signature(lines);
    const mine = await ctx.ds.getRepository(Order).find({ where: { customerId: user.id } });
    const order = mine.find((o) => signature(o.items ?? []) === sig);
    if (order) out.set(spec.key, order);
  }
  return out;
}

async function startRound(ctx: DemoCtx, rider: User, two: User, supervisor: User): Promise<void> {
  const logistics = ctx.app.get(LogisticsService);
  const delivery = ctx.app.get(DeliveryService);
  const parcels = ctx.app.get(ParcelsService);
  const tasks = ctx.ds.getRepository(DeliveryTask);
  const staff = actorOf(supervisor, ctx.mainHub.id, 'supervisor');
  const orders = await roundOrders(ctx);
  const now = Date.now();
  // R1 and R2 are on the road, R3 (the Kasa-Vubu stop, the most recent leg) was given a moment ago.
  const plan: { key: (typeof ROUND_KEYS)[number]; pickedAgoMin: number | null; updatedAgoMin: number }[] = [
    { key: 'R1', pickedAgoMin: 58, updatedAgoMin: 58 },
    { key: 'R2', pickedAgoMin: 49, updatedAgoMin: 49 },
    { key: 'R3', pickedAgoMin: null, updatedAgoMin: 24 },
  ];
  for (const step of plan) {
    const order = orders.get(step.key);
    if (!order) continue;
    let task = await tasks.findOne({ where: { orderId: order.id, kind: 'delivery' }, order: { createdAt: 'DESC' } });
    if (!task || task.riderId === two.id) continue; // made before: nothing more to do
    // The warehouse first gave the leg to Demo Rider (the 'at the warehouse' walk assigns it); the supervisor now hands it over to the rider whose round it joins.
    if (['unassigned', 'assigned'].includes(task.status)) await logistics.assign(task.id, two.id, staff);
    task = (await tasks.findOne({ where: { id: task.id } }))!;
    if (task.riderId !== two.id) continue;
    if (step.pickedAgoMin !== null && task.status === 'assigned') {
      // The same moves the rider makes in the app: scan the boxes on the way out, collect, set off.
      const list = await parcels.checklist(task);
      for (const p of list.parcels) if (!p.pickupScannedAt) await parcels.riderScan(two.id, { taskId: task.id, code: p.code, stage: 'pickup' });
      await delivery.updateStatus(task.id, 'picked_up', two.id);
      await delivery.updateStatus(task.id, 'in_transit', two.id);
    }
    const picked = step.pickedAgoMin !== null ? new Date(now - step.pickedAgoMin * MIN) : undefined;
    if (picked) await stampTask(ctx.ds, task.id, { pickedUpAt: picked });
    await q(ctx, 'UPDATE delivery_tasks SET updatedAt = ? WHERE id = ?', [new Date(now - step.updatedAgoMin * MIN), task.id]);
  }
}

/** Boxes in the rider's open legs: the bag the rider app and the desk show. */
async function bagOf(ctx: DemoCtx, rider: User): Promise<number> {
  const open = await ctx.ds.getRepository(DeliveryTask).find({ where: { riderId: rider.id, status: In(['assigned', 'picked_up', 'in_transit']) } });
  const codes = new Set<string>();
  let loose = 0;
  for (const t of open) {
    const rows: { code: string }[] = await q(ctx, 'SELECT DISTINCT code FROM parcels WHERE orderId = ? AND voidedAt IS NULL', [t.orderId]);
    if (rows.length) rows.forEach((r) => codes.add(r.code));
    else loose += 1;
  }
  return codes.size + loose;
}

// ── 2. positions and the shift ────────────────────────────────────────────────────

async function riderPositions(ctx: DemoCtx, rider: User, two: User, maluku: User): Promise<void> {
  const now = Date.now();
  const set = async (u: User, lat: number, lng: number, agoMin: number) => {
    // Never overwrite a position a real rider app shared since the seed ran.
    const row = (await q(ctx, 'SELECT lastPositionAt FROM users WHERE id = ?', [u.id]))[0] as { lastPositionAt: Date | null } | undefined;
    const demoAt = new Date(now - agoMin * MIN);
    if (row?.lastPositionAt && new Date(row.lastPositionAt).getTime() > demoAt.getTime()) return;
    await q(ctx, 'UPDATE users SET lastLat = ?, lastLng = ?, lastPositionAt = ? WHERE id = ?', [lat, lng, demoAt, u.id]);
  };
  // Demo Rider: back from the road, seen at the warehouse two hours ago (a stale position: shown as "last seen").
  await set(rider, -4.3112, 15.3131, 125);
  // Demo Rider Two: one minute ago at the Kasa-Vubu stop (fresh for 30 minutes, then the last stop of the open legs takes over).
  await set(two, ROUND_POSITION.lat, ROUND_POSITION.lng, 1);
  await set(maluku, -4.4621, 16.0792, 11);
  // The mid-round rider is clocked in (a shift older than 16 h is closed by the server: the tester then taps Start shift in the rider app).
  const shifts = ctx.app.get(ShiftService);
  const open = await ctx.ds.getRepository(RiderShift).findOne({ where: { riderId: two.id, endedAt: IsNull() } });
  if (!open) {
    await shifts.clockIn(two.id);
    await q(ctx, 'UPDATE rider_shifts SET startedAt = ? WHERE riderId = ? AND endedAt IS NULL', [new Date(now - 3 * H), two.id]);
  }
}

// ── 1. trace: a second rider shares the week, rows move to the moments of the legs ──

/**
 * Part of the closed legs of the last three weeks belong to the second rider (chosen by the leg's id, so a second run picks the
 * same ones). Only legs that finished before the second rider existed are touched, so a leg finished by a tester is never moved.
 */
async function shareTheWeek(ctx: DemoCtx, rider: User, two: User, taskIds: string[]): Promise<DeliveryTask[]> {
  const born = (await q(ctx, 'SELECT createdAt FROM users WHERE id = ?', [two.id]))[0]?.createdAt as Date | undefined;
  if (!born || !taskIds.length) return [];
  const since = new Date(Date.now() - 21 * D);
  const out: DeliveryTask[] = [];
  for (let i = 0; i < taskIds.length; i += 300) {
    const rows = await ctx.ds.getRepository(DeliveryTask).find({
      where: { id: In(taskIds.slice(i, i + 300)), riderId: rider.id, status: 'delivered', deliveredAt: LessThan(born) },
    });
    for (const t of rows) {
      if (!t.deliveredAt || t.deliveredAt < since || !['pickup', 'delivery'].includes(t.kind)) continue;
      if (t.disputeId || t.replacementId || t.exchangeId || t.runId || unit(t.id, 'share') >= 0.35) continue;
      out.push(t);
    }
  }
  if (!out.length) return [];
  const ids = out.map((t) => t.id);
  const ph = ids.map(() => '?').join(',');
  await q(ctx, `UPDATE delivery_tasks SET riderId = ? WHERE id IN (${ph}) AND riderId = ?`, [two.id, ...ids, rider.id]);
  await q(ctx, `UPDATE delivery_task_events SET riderId = ? WHERE taskId IN (${ph}) AND riderId = ?`, [two.id, ...ids, rider.id]);
  await q(ctx, `UPDATE parcel_scans SET actorId = ? WHERE taskId IN (${ph}) AND actorId = ?`, [two.id, ...ids, rider.id]);
  await q(ctx, `UPDATE delivery_proofs SET riderId = ? WHERE taskId IN (${ph}) AND riderId = ?`, [two.id, ...ids, rider.id]);
  return out;
}

interface Pins {
  seller: Map<string, GeoPoint>;
  hub: Map<string, GeoPoint>;
}

const pin = (lat: number | null | undefined, lng: number | null | undefined): GeoPoint | null =>
  typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;

async function pinsOf(ctx: DemoCtx): Promise<Pins> {
  const sellers = await ctx.ds.getRepository(Seller).find();
  const seller = new Map<string, GeoPoint>();
  for (const s of sellers) {
    const p = pin(s.pickupLat, s.pickupLng);
    if (p) {
      seller.set(s.id, p);
      if (s.userId) seller.set(s.userId, p);
    }
  }
  const hub = new Map<string, GeoPoint>();
  for (const h of [ctx.mainHub, ctx.demoHub] as Hub[]) {
    const p = pin(h.lat, h.lng);
    if (p) hub.set(h.id, p);
  }
  return { seller, hub };
}

/** Where a leg starts and ends on the map (the same pins the return-trip rules read). */
function endsOf(t: DeliveryTask, pins: Pins, customer: GeoPoint | null): { from: GeoPoint | null; to: GeoPoint | null } {
  const sellerPin = t.sellerId ? pins.seller.get(t.sellerId) ?? null : null;
  const hubPin = (id: string | null | undefined) => (id ? pins.hub.get(id) ?? null : null);
  switch (t.kind) {
    case 'pickup':
      return { from: sellerPin, to: hubPin(t.toHubId ?? t.hubId) };
    case 'express':
      return { from: sellerPin, to: customer };
    case 'delivery':
    case 'replacement_delivery':
      return { from: hubPin(t.fromHubId ?? t.hubId), to: customer };
    case 'return_pickup':
      return { from: customer, to: hubPin(t.toHubId ?? t.hubId) };
    case 'return_to_seller':
      return { from: hubPin(t.fromHubId ?? t.hubId), to: sellerPin };
    default:
      return { from: hubPin(t.fromHubId), to: hubPin(t.toHubId) };
  }
}

const lerp = (a: GeoPoint, b: GeoPoint, f: number): GeoPoint => ({ lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f });
const jitter = (p: GeoPoint, id: string): GeoPoint => ({ lat: p.lat + (unit(id, 'a') - 0.5) * 0.0012, lng: p.lng + (unit(id, 'b') - 0.5) * 0.0012 });

/** What a row of each type is anchored to on the task (the moment the leg's own columns record). */
function anchorOf(type: string, t: DeliveryTask): Date | null {
  switch (type) {
    case 'assigned':
      // A leg still waiting for its rider has not moved since it was given: its last update is the moment.
      return t.status === 'assigned' ? (t.updatedAt ?? null) : null;
    case 'picked_up':
      return t.pickedUpAt ?? null;
    case 'delivered':
    case 'scanned_in':
    case 'returned':
      return t.deliveredAt ?? t.receivedAt ?? null;
    case 'failed':
    case 'voided':
      return t.updatedAt ?? null;
    default:
      return null;
  }
}

/** Moments of each event of a leg, from the leg's own timestamps. Events with no moment to follow are left as they are (null). */
function targetsOf(t: DeliveryTask, events: DeliveryTaskEvent[], now: number): (number | null)[] {
  const created = t.createdAt.getTime();
  const picked = t.pickedUpAt?.getTime() ?? null;
  const end = (t.deliveredAt ?? t.receivedAt ?? (['failed', 'delivered'].includes(t.status) ? t.updatedAt : null))?.getTime() ?? null;
  const lo = Math.max(created, t.readyAt?.getTime() ?? 0);
  const firstId = events.find((e) => e.type === 'assigned')?.id ?? '';
  // When the leg was given to the rider who has it (the last `assigned` row), from the leg's own columns.
  const lastAssigned = [...events].reverse().find((e) => e.type === 'assigned');
  const final =
    picked !== null
      ? Math.min(picked - 2 * MIN, Math.max(lo + 2 * MIN, picked - 75 * MIN - Math.round(unit(lastAssigned?.id ?? firstId) * 30 * MIN)))
      : t.status === 'assigned'
        ? t.updatedAt.getTime()
        : Math.min(created + 15 * MIN + Math.round(unit(lastAssigned?.id ?? firstId) * 20 * MIN), end ?? now);
  const handedOver = events.some((e) => e.type === 'unassigned');
  const out = events.map((e) => {
    switch (e.type) {
      case 'assigned':
        // After a hand-over the first rider got it earlier (hours before) and the second rider's row is the leg's own moment.
        if (handedOver && e.id === firstId) return Math.max(Math.min(lo + 2 * MIN, final - 2 * MIN), final - 3 * H - Math.round(unit(e.id, 'h') * H));
        return e.id === (lastAssigned?.id ?? firstId) ? final : null;
      case 'unassigned':
        return final - 1;
      case 'picked_up':
        return picked;
      case 'in_transit':
        return picked === null ? null : Math.min(picked + 3 * MIN + Math.round(unit(e.id) * 8 * MIN), (end ?? now) - MIN);
      case 'delivered':
      case 'scanned_in':
      case 'returned':
        return end;
      case 'failed':
      case 'voided':
        return t.updatedAt.getTime();
      default:
        return null;
    }
  });
  // Keep the order of the rows: never earlier than the row before, one millisecond apart at least.
  let prev = -Infinity;
  return out.map((v) => {
    if (v === null) return null;
    const x = Math.max(v, prev + 1);
    prev = x;
    return Math.min(x, now);
  });
}

/**
 * The services wrote every row while the seed ran, "now"; the legs were then dated into the past. Each leg whose rows are later than
 * the leg's own moments (by more than five minutes) gets its rows moved to those moments, and the rider-side rows get the place
 * (the seller's pin, the road, the customer's pin or the warehouse). A leg whose rows already agree with it (made or moved by a
 * tester, or already settled) is never touched, so a second run changes nothing.
 */
async function retimeTrace(ctx: DemoCtx, taskIds: string[]): Promise<{ retimed: number; positioned: number }> {
  const pins = await pinsOf(ctx);
  const tasksRepo = ctx.ds.getRepository(DeliveryTask);
  const eventsRepo = ctx.ds.getRepository(DeliveryTaskEvent);
  const now = Date.now();
  let retimed = 0;
  let positioned = 0;
  for (let i = 0; i < taskIds.length; i += 200) {
    const part = taskIds.slice(i, i + 200);
    const tasks = await tasksRepo.find({ where: { id: In(part) } });
    const events = await eventsRepo.find({ where: { taskId: In(part) }, order: { at: 'ASC', id: 'ASC' } });
    const byTask = new Map<string, DeliveryTaskEvent[]>();
    for (const e of events) byTask.set(e.taskId, [...(byTask.get(e.taskId) ?? []), e]);
    for (const t of tasks) {
      const evs = byTask.get(t.id) ?? [];
      if (!evs.length) continue;
      const late = evs.some((e) => {
        const a = anchorOf(e.type, t);
        return !!a && new Date(e.at).getTime() - a.getTime() > 5 * MIN;
      });
      if (!late) continue;
      const targets = targetsOf(t, evs, now);
      const customer = t.address ? parseAddressPin(t.address).point : null;
      const ends = endsOf(t, pins, customer);
      for (const [k, e] of evs.entries()) {
        const target = targets[k];
        const patch: Partial<DeliveryTaskEvent> = {};
        if (target !== null) patch.at = new Date(target);
        if (e.lat === null && e.lng === null) {
          let p: GeoPoint | null = null;
          if (e.type === 'picked_up') p = ends.from;
          else if (e.type === 'in_transit') p = ends.from && ends.to ? lerp(ends.from, ends.to, 0.35 + unit(e.id, 'f') * 0.3) : null;
          else if (['delivered', 'scanned_in', 'failed', 'returned'].includes(e.type)) p = ends.to;
          if (p) {
            const j = jitter(p, e.id);
            patch.lat = j.lat;
            patch.lng = j.lng;
            positioned++;
          }
        }
        if (Object.keys(patch).length) await eventsRepo.update({ id: e.id }, patch);
      }
      retimed++;
    }
  }
  return { retimed, positioned };
}

// ── 5. earnings ───────────────────────────────────────────────────────────────────

/**
 * `rider_earnings` lines for the last two pay weeks, by the rules of `docs/contracts/rider-incentives.md` section 2 (`creditsOf`,
 * parcels counted once per rider, basis and leg kind, amount = parcels x rate) from the real trace rows. The platform switch is not
 * read or changed: the lines exist, the rider sees them once the admin turns incentives on. Last week is approved and paid (one
 * reference per rider), this week is pending, one pending line was voided by finance with a reason.
 */
async function seedEarnings(ctx: DemoCtx, riders: User[], finance: User): Promise<MilestoneReport['earnings']> {
  const out = { created: 0, paid: 0, pending: 0, voided: 0 };
  const zone = (await ctx.app.get(HubOpsSettingsService).ops(ctx.mainHub.id)).timezone || DEFAULT_HUB_OPS.timezone;
  const now = new Date();
  const current = periodOf(now, zone);
  const last = periodOf(new Date(current.start.getTime() - 3 * D), zone);
  const repo = ctx.ds.getRepository(RiderEarning);
  const rid = riders.map((r) => r.id);
  const events = await ctx.ds.getRepository(DeliveryTaskEvent).find({
    where: { riderId: In(rid), type: In(['scanned_in', 'delivered']) },
    order: { at: 'ASC', id: 'ASC' },
  });
  // The lines that exist already (the live hook wrote some if incentives were on while the seed ran): their dates follow the re-timed rows.
  const have = await repo.find({ where: { riderId: In(rid) } });
  const byKey = new Map(have.map((l) => [`${l.traceEventId}|${l.basis}`, l]));
  const counted = new Map<string, Set<string>>();
  for (const l of have) if (l.status !== 'voided') for (const c of codesOf(l.codes)) addTo(counted, `${l.riderId}|${l.basis}|${l.kind}`, c);
  for (const e of events) {
    const at = new Date(e.at);
    for (const l of [byKey.get(`${e.id}|pickup`), byKey.get(`${e.id}|delivery`)]) {
      if (!l || Math.abs(l.earnedAt.getTime() - at.getTime()) < MIN) continue;
      const p = periodOf(at, zone);
      await repo.update({ id: l.id }, { earnedAt: at, periodStart: p.start, periodEnd: p.end });
    }
  }
  const fresh: RiderEarning[] = [];
  for (const e of events) {
    if (at(e) < last.start.getTime()) continue;
    let meta: Record<string, unknown> = {};
    try {
      meta = e.meta ? (JSON.parse(e.meta) as Record<string, unknown>) : {};
    } catch {
      meta = {};
    }
    for (const basis of creditsOf({ type: e.type, kind: e.kind, riderId: e.riderId, meta })) {
      if (byKey.has(`${e.id}|${basis}`)) continue;
      const codes = codesOf(e.parcelIds);
      const key = `${e.riderId}|${basis}|${e.kind}`;
      const open = codes.filter((c) => !counted.get(key)?.has(c));
      const parcels = codes.length ? open.length : 1;
      if (parcels < 1) continue;
      for (const c of open) addTo(counted, key, c);
      const rate = basis === 'pickup' ? DEMO_RATE_PICKUP_USD : DEMO_RATE_DELIVERY_USD;
      const when = new Date(e.at);
      const p = periodOf(when, zone);
      fresh.push(
        repo.create({
          riderId: e.riderId as string,
          hubId: e.hubId ?? null,
          traceEventId: e.id,
          taskId: e.taskId,
          orderReference: e.orderReference,
          kind: e.kind as RiderEarning['kind'],
          basis: basis as EarningBasis,
          parcels,
          codes: codes.length ? JSON.stringify(open) : null,
          rateUsd: rate,
          amountUsd: amountOf(parcels, rate),
          status: 'pending' as EarningStatus,
          periodStart: p.start,
          periodEnd: p.end,
          earnedAt: when,
        }),
      );
    }
  }
  // Last week: approved on the Monday, paid on the Tuesday with one reference per rider. This week: pending.
  const audit = ctx.ds.getRepository(AuditLog);
  const refs = new Map<string, string>();
  for (const l of fresh) {
    if (l.periodStart.getTime() < current.start.getTime()) {
      const approvedAt = new Date(Math.min(l.periodEnd.getTime() + 9 * H, now.getTime()));
      const paidAt = new Date(Math.min(l.periodEnd.getTime() + 33 * H, now.getTime()));
      const n = riders.findIndex((r) => r.id === l.riderId) + 1;
      const ref = refs.get(l.riderId) ?? `MP-${paidAt.toISOString().slice(2, 10).replace(/-/g, '')}-${String(40 + n * 17)}`;
      refs.set(l.riderId, ref);
      Object.assign(l, { status: 'paid', approvedAt, approvedById: finance.id, paidAt, paidById: finance.id, paidRef: ref });
    }
  }
  // One pending line of this week voided by finance, with a reason.
  const target = fresh.filter((l) => l.status === 'pending' && l.basis === 'delivery').sort((a, b) => a.earnedAt.getTime() - b.earnedAt.getTime())[0];
  if (target) Object.assign(target, { status: 'voided', voidReason: 'Customer says the parcel never arrived: checked with the rider, sent again as a new leg', voidedAt: new Date(Math.min(now.getTime() - 10 * MIN, target.earnedAt.getTime() + 20 * H)), voidedById: finance.id });
  for (const l of fresh) {
    const saved = await repo.save(l);
    await q(ctx, 'UPDATE rider_earnings SET createdAt = ? WHERE id = ?', [l.earnedAt, saved.id]);
    out.created++;
    out[l.status === 'paid' ? 'paid' : l.status === 'voided' ? 'voided' : 'pending']++;
  }
  // The audit trail and the notice a finance admin's real actions leave (one per rider and step).
  const paid = fresh.filter((l) => l.status === 'paid');
  for (const [riderId, ref] of refs) {
    const mine = paid.filter((l) => l.riderId === riderId);
    if (!mine.length) continue;
    const total = Math.round(mine.reduce((s, l) => s + l.amountUsd, 0) * 100) / 100;
    const parcels = mine.reduce((s, l) => s + l.parcels, 0);
    const approvedAt = mine[0].approvedAt as Date;
    const paidAt = mine[0].paidAt as Date;
    for (const [action, when, detail] of [
      ['rider.pay.approved', approvedAt, `${mine.length} line(s) · $${total.toFixed(2)}`],
      ['rider.pay.paid', paidAt, `${mine.length} line(s) · $${total.toFixed(2)} · ref ${ref}`],
    ] as const) {
      const row = await audit.save(audit.create({ actor: finance.name, role: finance.role, action, entity: 'rider_earning', entityId: mine[0].id, detail }));
      await q(ctx, 'UPDATE audit_logs SET createdAt = ? WHERE id = ?', [when, row.id]);
    }
    const notice = await ctx.app
      .get(NotificationsService)
      .toUser(riderId, { title: 'Incentive paid', body: `$${total.toFixed(2)} for ${parcels} parcel${parcels === 1 ? '' : 's'} was paid. Reference ${ref}.`, type: 'earnings', extra: { view: 'earnings' } })
      .catch(() => null);
    if (notice) await q(ctx, 'UPDATE notifications SET createdAt = ? WHERE id = ?', [paidAt, notice.id]);
  }
  if (target) {
    const row = await audit.save(audit.create({ actor: finance.name, role: finance.role, action: 'rider.earning.voided', entity: 'rider_earning', entityId: target.id, detail: `${target.orderReference} · ${target.voidReason}` }));
    await q(ctx, 'UPDATE audit_logs SET createdAt = ? WHERE id = ?', [target.voidedAt, row.id]);
  }
  return out;
}

const at = (e: DeliveryTaskEvent): number => new Date(e.at).getTime();

function addTo(map: Map<string, Set<string>>, key: string, v: string): void {
  const s = map.get(key) ?? new Set<string>();
  s.add(v);
  map.set(key, s);
}
