import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { DeliveryTask, Hub, Order, Parcel, ParcelGroupOrder, RiderShift, RiderVehicle, Seller, User } from '../database/entities';
import { GeoPoint, isGeoPoint, parseAddressPin } from '../common/geo/geo';
import { freshPosition } from '../trace/position';
import { MAX_SHIFT_HOURS } from '../shifts/shift.service';
import { riderFits } from './leg-rules';
import { HubOps } from './hub-ops-rules';
import { HubOpsSettingsService } from './hub-ops-settings.service';
import { cargoMatches } from './parcel-rules';
import {
  DistanceFrom,
  NEAR_KINDS,
  NearRider,
  WaitingPickup,
  bagCapacityOf,
  bagLabel,
  bagLoad,
  boxesOfLeg,
  customerAddressText,
  distanceFor,
  lastStopOf,
  pickNearest,
  roundKm,
  stopOfLeg,
  suggestFor,
} from './return-trip-rules';

const OPEN_ON_ROAD = ['assigned', 'picked_up', 'in_transit'] as const;

/** A rider with everything the return-trip rules need: who they are, their bag, their shift and where they are. */
export interface RiderState extends NearRider {
  hubId: string | null;
  phone: string | null;
  vehicleType: string | null;
  /** `on`, `break` or `off`. */
  shift: 'on' | 'break' | 'off';
  /** Raw stored position and when it was stored (what "last seen" shows), fresh or not. */
  lastLat: number | null;
  lastLng: number | null;
  lastPositionAt: Date | null;
}

/** What the assign modal and the Riders page add to a rider row. */
export interface RiderTripFacts {
  onShift: boolean;
  shift: 'on' | 'break' | 'off';
  bagLoad: number;
  bagCapacity: number;
  bag: string;
  vehicleType: string | null;
  /** Kilometres to the task's pickup point (the nearer of the fresh position and the last stop), null when unknown. */
  distanceKm: number | null;
  distanceFrom: DistanceFrom | null;
  /** Seconds since the position was stored (null = never). */
  lastSeenSeconds: number | null;
}

export interface PickupSuggestion {
  taskId: string;
  orderReference: string;
  kind: string;
  km: number;
  from: DistanceFrom;
  boxes: number;
  sellerId: string | null;
  sellerName: string | null;
  /** Readable text: the seller's pickup address, or for a return pickup the customer's address as the desk shows it (never JSON). */
  address: string | null;
  /** Return pickups only: the customer's name and area (commune or city), as the desk shows them. */
  customerName: string | null;
  area: string | null;
  readyAt: Date | null;
  createdAt: Date;
}

export interface RiderSuggestions {
  riderId: string;
  riderName: string;
  shift: 'on' | 'break' | 'off';
  bagLoad: number;
  bagCapacity: number;
  bag: string;
  lastSeenSeconds: number | null;
  pickups: PickupSuggestion[];
}

/**
 * Return-trip reads (R6 / T3): who is where, what each rider carries, which ready pickups wait, and which rider a pickup is nearest
 * to. It only READS and ranks; giving a pickup to a rider is `LogisticsService` (so it goes through `giveTo`, traced and audited).
 * Depends on no other logistics service, so `LogisticsService` and `RiderService` can both use it.
 */
@Injectable()
export class ReturnTripService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(DeliveryTask) private readonly tasks: Repository<DeliveryTask>,
    @InjectRepository(RiderShift) private readonly shifts: Repository<RiderShift>,
    @InjectRepository(RiderVehicle) private readonly vehicles: Repository<RiderVehicle>,
    @InjectRepository(Seller) private readonly sellers: Repository<Seller>,
    @InjectRepository(Hub) private readonly hubs: Repository<Hub>,
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectRepository(Parcel) private readonly parcels: Repository<Parcel>,
    @InjectRepository(ParcelGroupOrder) private readonly groups: Repository<ParcelGroupOrder>,
    private readonly hubOps: HubOpsSettingsService,
  ) {}

  // ── boxes ──────────────────────────────────────────────────────────────────
  /** The live label codes each leg carries (a leg with none is absent from the map). Same cargo rule as the scan checklist. */
  async codesOf(tasks: readonly DeliveryTask[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!tasks.length) return out;
    const orderIds = [...new Set(tasks.map((t) => t.orderId))];
    const members = await this.groups.find({ where: { orderId: In(orderIds) } });
    const groupOf = new Map(members.map((r) => [r.orderId, r.groupId]));
    const groupIds = [...new Set(members.map((r) => r.groupId))];
    const rows = await this.parcels.find({ where: groupIds.length ? [{ orderId: In(orderIds), voidedAt: IsNull() }, { groupId: In(groupIds), voidedAt: IsNull() }] : { orderId: In(orderIds), voidedAt: IsNull() } });
    for (const t of tasks) {
      const g = groupOf.get(t.orderId);
      const mine = rows.filter((p) => (p.groupId ? p.groupId === g : p.orderId === t.orderId) && cargoMatches(t, p));
      if (mine.length) out.set(t.id, [...new Set(mine.map((p) => p.code))]);
    }
    return out;
  }

  /** The boxes of one leg: its labels, or 1. */
  async boxesOf(task: DeliveryTask): Promise<number> {
    return boxesOfLeg((await this.codesOf([task])).get(task.id) ?? []);
  }

  // ── points ─────────────────────────────────────────────────────────────────
  private async sellerRows(tasks: readonly DeliveryTask[]): Promise<Map<string, Seller>> {
    const keys = [...new Set(tasks.map((t) => t.sellerId).filter((x): x is string => !!x))];
    const rows = keys.length ? await this.sellers.find({ where: [{ id: In(keys) }, { userId: In(keys) }] }) : [];
    const out = new Map<string, Seller>();
    for (const k of keys) {
      const s = rows.find((r) => r.id === k) ?? rows.find((r) => r.userId === k);
      if (s) out.set(k, s);
    }
    return out;
  }

  private pinOf(lat: number | null | undefined, lng: number | null | undefined): GeoPoint | null {
    const p = { lat: Number(lat), lng: Number(lng) };
    return lat != null && lng != null && isGeoPoint(p) ? p : null;
  }

  /** The map pins at the two ends of each leg (seller pin, customer address pin, warehouse position). */
  private async endsOf(tasks: readonly DeliveryTask[]): Promise<Map<string, { from: GeoPoint | null; to: GeoPoint | null }>> {
    const out = new Map<string, { from: GeoPoint | null; to: GeoPoint | null }>();
    if (!tasks.length) return out;
    const hubs = new Map((await this.hubs.find()).map((h) => [h.id, h]));
    const sellers = await this.sellerRows(tasks);
    const needOrder = tasks.filter((t) => !t.address && ['delivery', 'express', 'replacement_delivery', 'return_pickup'].includes(t.kind));
    const orders = needOrder.length ? new Map((await this.orders.find({ where: { id: In([...new Set(needOrder.map((t) => t.orderId))]) }, select: ['id', 'shippingAddress'] as never })).map((o) => [o.id, o])) : new Map<string, Order>();
    const hubPin = (id: string | null | undefined) => (id ? this.pinOf(hubs.get(id)?.lat, hubs.get(id)?.lng) : null);
    const sellerPin = (t: DeliveryTask) => {
      const s = t.sellerId ? sellers.get(t.sellerId) : null;
      return s ? this.pinOf(s.pickupLat, s.pickupLng) : null;
    };
    const customerPin = (t: DeliveryTask) => parseAddressPin(t.address ?? orders.get(t.orderId)?.shippingAddress ?? null).point;
    for (const t of tasks) {
      let from: GeoPoint | null = null;
      let to: GeoPoint | null = null;
      switch (t.kind) {
        case 'pickup':
          from = sellerPin(t);
          to = hubPin(t.toHubId);
          break;
        case 'express':
          from = sellerPin(t);
          to = customerPin(t);
          break;
        case 'delivery':
        case 'replacement_delivery':
          from = hubPin(t.fromHubId ?? t.hubId);
          to = customerPin(t);
          break;
        case 'return_pickup':
          from = customerPin(t);
          to = hubPin(t.toHubId);
          break;
        case 'return_to_seller':
          from = hubPin(t.fromHubId ?? t.hubId);
          to = sellerPin(t);
          break;
        default:
          from = hubPin(t.fromHubId);
          to = hubPin(t.toHubId);
      }
      out.set(t.id, { from, to });
    }
    return out;
  }

  /**
   * Where a leg is collected: the seller's pin for a pickup, the customer's address pin for a return pickup. For the legs of the
   * assign modal that start at a warehouse (delivery, transfer, return to seller) the warehouse; for an express leg the seller.
   */
  async originOf(task: DeliveryTask): Promise<GeoPoint | null> {
    return (await this.endsOf([task])).get(task.id)?.from ?? null;
  }

  // ── riders ─────────────────────────────────────────────────────────────────
  /** The riders as the return-trip rules see them (shift, bag, positions). `riders` are active riders already filtered by the caller. */
  async states(riders: readonly User[], ops: HubOps, now: Date = new Date()): Promise<RiderState[]> {
    if (!riders.length) return [];
    const ids = riders.map((r) => r.id);
    const cutoff = now.getTime() - MAX_SHIFT_HOURS * 3_600_000;
    const [shifts, vehicles, open] = await Promise.all([
      this.shifts.find({ where: { riderId: In(ids), endedAt: IsNull() } }),
      this.vehicles.find({ where: { riderId: In(ids) } }),
      this.tasks.find({ where: { riderId: In(ids), status: In([...OPEN_ON_ROAD]) } }),
    ]);
    const codes = await this.codesOf(open);
    const ends = await this.endsOf(open);
    return riders.map((r) => {
      const shift = shifts.filter((s) => s.riderId === r.id && s.startedAt.getTime() > cutoff).sort((a, b) => +b.startedAt - +a.startedAt)[0];
      const mine = open.filter((t) => t.riderId === r.id);
      const vehicle = vehicles.find((v) => v.riderId === r.id);
      const capacity = bagCapacityOf(vehicle?.type, ops.bagCapacity);
      const load = bagLoad(mine.map((t) => ({ codes: codes.get(t.id) ?? [] })));
      const stored = { lat: r.lastLat ?? null, lng: r.lastLng ?? null, at: r.lastPositionAt ?? null };
      return {
        id: r.id,
        name: r.name,
        hubId: r.hubId ?? null,
        phone: r.phone ?? null,
        open: mine.length,
        load,
        capacity,
        vehicleType: vehicle?.type ?? null,
        shift: !shift ? 'off' : shift.breakStartedAt ? 'break' : 'on',
        onShift: !!shift && !shift.breakStartedAt,
        position: freshPosition(stored, now),
        lastStop: lastStopOf(mine.map((t) => ({ kind: t.kind, status: t.status, updatedAt: t.updatedAt, from: ends.get(t.id)?.from ?? null, to: ends.get(t.id)?.to ?? null }))),
        lastLat: stored.lat,
        lastLng: stored.lng,
        lastPositionAt: stored.at,
      } satisfies RiderState;
    });
  }

  /** The active riders of a warehouse as states. */
  async statesOfHub(hubId: string, ops: HubOps, now: Date = new Date()): Promise<RiderState[]> {
    return this.states(await this.users.find({ where: { role: 'rider', active: true, hubId } }), ops, now);
  }

  /** The nearest rider for a leg under `near_rider`, or null (nobody clocked in, with room, within the radius): the caller falls back to `least_busy`. */
  async nearestFor(task: DeliveryTask, ops: HubOps, now: Date = new Date(), group: readonly DeliveryTask[] = [task]): Promise<{ rider: RiderState; km: number; from: DistanceFrom } | null> {
    if (!task.hubId || !NEAR_KINDS.includes(task.kind)) return null;
    const point = await this.originOf(task);
    if (!point) return null;
    const riders = (await this.statesOfHub(task.hubId, ops, now)).filter((r) => riderFits(task, r.hubId));
    // Room for the leg AND its sibling legs together (the shared check); pickNearest then only ranks by distance.
    const roomy = new Set((await this.withRoomFor(group, riders, ops, now)).map((r) => r.id));
    return pickNearest(point, 0, riders.filter((r) => roomy.has(r.id)), ops.returnTripRadiusKm);
  }

  /**
   * THE shared "has room" check of every auto-assignment path: keep the candidates whose bag still holds ALL of `legs` on top of what
   * they carry now (distinct labels, so sibling legs of one label set count once; a leg with no label counts 1). Applies to every leg
   * kind that carries boxes: return_to_seller, replacement_delivery, deliveries, pickups, return_pickup, express. A rider already
   * carrying some of the legs is not charged for them twice.
   */
  async withRoomFor<C extends { id: string }>(legs: readonly DeliveryTask[], candidates: readonly C[], ops: HubOps, now: Date = new Date()): Promise<C[]> {
    if (!candidates.length) return [];
    if (!legs.length) return [...candidates];
    const riders = await this.users.find({ where: { id: In(candidates.map((c) => c.id)) } });
    const states = await this.states(riders, ops, now);
    const open = await this.tasks.find({ where: { riderId: In(riders.map((r) => r.id)), status: In([...OPEN_ON_ROAD]) } });
    const codes = await this.codesOf([...open, ...legs]);
    const room = new Set<string>();
    for (const s of states) {
      const mine = open.filter((t) => t.riderId === s.id);
      const mineIds = new Set(mine.map((t) => t.id));
      const all = [...mine, ...legs.filter((l) => !mineIds.has(l.id))];
      if (bagLoad(all.map((t) => ({ codes: codes.get(t.id) ?? [] }))) <= s.capacity) room.add(s.id);
    }
    return candidates.filter((c) => room.has(c.id));
  }

  /** Keep the candidates whose bag has room for this one leg. */
  async withRoom<C extends { id: string }>(task: DeliveryTask, candidates: readonly C[], ops: HubOps, now: Date = new Date()): Promise<C[]> {
    return this.withRoomFor([task], candidates, ops, now);
  }

  // ── waiting pickups ────────────────────────────────────────────────────────
  /** The ready pickups of a warehouse nobody has been given (seller pickups marked ready, and customers' return pickups). */
  async waitingPickups(hubId: string): Promise<DeliveryTask[]> {
    const rows = await this.tasks.find({ where: { hubId, status: 'unassigned', runId: IsNull(), kind: In([...NEAR_KINDS]) }, order: { createdAt: 'ASC' }, take: 500 });
    return rows.filter((t) => t.kind !== 'pickup' || !!t.readyAt);
  }

  /** The waiting pickups with their pins and boxes (the input of {@link suggestFor}). */
  private async waitingWithPoints(hubId: string): Promise<{ task: DeliveryTask; wp: WaitingPickup }[]> {
    const tasks = await this.waitingPickups(hubId);
    const codes = await this.codesOf(tasks);
    const ends = await this.endsOf(tasks);
    return tasks.map((task) => ({ task, wp: { id: task.id, point: ends.get(task.id)?.from ?? null, boxes: boxesOfLeg(codes.get(task.id) ?? []), readyAt: task.readyAt ?? null } }));
  }

  /**
   * `warehouse:pickupSuggestions`: for each rider on shift (or one rider), the ready unassigned pickups within the radius that fit in
   * their bag, nearest first. Riders with nothing to suggest are left out unless one rider was asked for.
   */
  async suggestions(hubId: string, riderId: string | null, now: Date = new Date()): Promise<RiderSuggestions[]> {
    const ops = await this.hubOps.ops(hubId);
    let states = await this.statesOfHub(hubId, ops, now);
    if (riderId) states = states.filter((s) => s.id === riderId);
    const waiting = await this.waitingWithPoints(hubId);
    const sellers = await this.sellerRows(waiting.map((w) => w.task));
    const returnOrderIds = [...new Set(waiting.filter((w) => w.task.kind === 'return_pickup').map((w) => w.task.orderId))];
    const returnOrders = new Map<string, Order>(
      returnOrderIds.length ? (await this.orders.find({ where: { id: In(returnOrderIds) }, select: ['id', 'shippingAddress', 'customerName'] as never })).map((o) => [o.id, o]) : [],
    );
    const out: RiderSuggestions[] = [];
    for (const s of states) {
      const picked = suggestFor(s, waiting.filter((w) => riderFits(w.task, s.hubId)).map((w) => w.wp), ops.returnTripRadiusKm);
      if (!picked.length && !riderId) continue;
      out.push({
        riderId: s.id,
        riderName: s.name,
        shift: s.shift,
        bagLoad: s.load,
        bagCapacity: s.capacity,
        bag: bagLabel(s.load, s.capacity),
        lastSeenSeconds: s.lastPositionAt ? Math.max(0, Math.round((now.getTime() - s.lastPositionAt.getTime()) / 1000)) : null,
        pickups: picked.map((x) => {
          const t = waiting.find((w) => w.task.id === x.pickup.id)!.task;
          const seller = t.sellerId ? sellers.get(t.sellerId) : null;
          const ret = t.kind === 'return_pickup' ? customerAddressText(t.address ?? returnOrders.get(t.orderId)?.shippingAddress ?? null) : null;
          return {
            taskId: t.id,
            orderReference: t.orderReference,
            kind: t.kind,
            km: roundKm(x.km),
            from: x.from,
            boxes: x.pickup.boxes,
            sellerId: seller?.id ?? t.sellerId ?? null,
            sellerName: seller?.name ?? null,
            address: ret ? ret.text : (seller?.pickupAddress ?? t.pickupAddress ?? null),
            customerName: ret ? (returnOrders.get(t.orderId)?.customerName ?? null) : null,
            area: ret ? ret.area : null,
            readyAt: t.readyAt ?? null,
            createdAt: t.createdAt,
          };
        }),
      });
    }
    return out.sort((a, b) => (a.pickups[0]?.km ?? Infinity) - (b.pickups[0]?.km ?? Infinity) || a.riderName.localeCompare(b.riderName));
  }

  /**
   * The ready pickups a rider could be given right now, nearest first (the trigger of the return trip): with room in the bag and within
   * the radius of `anchor` (their fresh position, else the stop they just finished). Never more than fit.
   */
  async pickupsFor(rider: RiderState, ops: HubOps, anchor: GeoPoint | null): Promise<{ task: DeliveryTask; km: number; boxes: number }[]> {
    if (!rider.hubId || !rider.onShift) return [];
    const waiting = await this.waitingWithPoints(rider.hubId);
    const withAnchor: NearRider = { ...rider, position: rider.position ?? anchor };
    const picked = suggestFor(withAnchor, waiting.filter((w) => riderFits(w.task, rider.hubId)).map((w) => w.wp), ops.returnTripRadiusKm, 50);
    return picked.map((x) => ({ task: waiting.find((w) => w.task.id === x.pickup.id)!.task, km: x.km, boxes: x.pickup.boxes }));
  }

  // ── what the desk and the rider app show ───────────────────────────────────
  /** Per rider id: shift, bag and the distance to a task's pickup point (for the assign modal). */
  async factsFor(task: DeliveryTask | null, riders: readonly User[], ops: HubOps, now: Date = new Date()): Promise<Map<string, RiderTripFacts>> {
    const states = await this.states(riders, ops, now);
    const point = task ? await this.originOf(task) : null;
    const out = new Map<string, RiderTripFacts>();
    for (const s of states) {
      const d = distanceFor(point, s);
      out.set(s.id, {
        onShift: s.onShift,
        shift: s.shift,
        bagLoad: s.load,
        bagCapacity: s.capacity,
        bag: bagLabel(s.load, s.capacity),
        vehicleType: s.vehicleType,
        distanceKm: d ? roundKm(d.km) : null,
        distanceFrom: d?.from ?? null,
        lastSeenSeconds: s.lastPositionAt ? Math.max(0, Math.round((now.getTime() - s.lastPositionAt.getTime()) / 1000)) : null,
      });
    }
    return out;
  }

  /** The same facts for riders of several warehouses (each rider's own warehouse settings), without a task: shift, bag, last seen. */
  async factsOfRiders(riders: readonly User[], now: Date = new Date()): Promise<Map<string, RiderTripFacts>> {
    const out = new Map<string, RiderTripFacts>();
    const hubIds = [...new Set(riders.map((r) => r.hubId ?? ''))];
    for (const h of hubIds) {
      const ops = await this.hubOps.ops(h || null);
      for (const [id, f] of await this.factsFor(null, riders.filter((r) => (r.hubId ?? '') === h), ops, now)) out.set(id, f);
    }
    return out;
  }

  /** A rider's bag for the rider app: boxes carried, the bag's size, the vehicle it comes from. */
  async bagOf(riderId: string, now: Date = new Date()): Promise<{ load: number; capacity: number; label: string; vehicleType: string | null }> {
    const rider = await this.users.findOne({ where: { id: riderId } });
    const ops = await this.hubOps.ops(rider?.hubId);
    const [s] = rider ? await this.states([rider], ops, now) : [];
    const load = s?.load ?? 0;
    const capacity = s?.capacity ?? bagCapacityOf(null, ops.bagCapacity);
    return { load, capacity, label: bagLabel(load, capacity), vehicleType: s?.vehicleType ?? null };
  }

  /** The stop where a leg ends (rider app map, "nearest first"): exposed for the rider payload. */
  async stopOf(tasks: readonly DeliveryTask[]): Promise<Map<string, GeoPoint | null>> {
    const ends = await this.endsOf(tasks);
    return new Map(tasks.map((t) => [t.id, stopOfLeg({ kind: t.kind, status: t.status, from: ends.get(t.id)?.from ?? null, to: ends.get(t.id)?.to ?? null })]));
  }
}
