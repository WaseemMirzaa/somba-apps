import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThanOrEqual, Repository } from 'typeorm';
import { DELIVERY_KINDS, DeliveryTask, DeliveryTaskEvent, Hub, Order, User } from '../database/entities';
import { countParcels } from '../incentives/incentive-rules';
import { LogisticsService } from '../logistics/logistics.service';
import { ReturnTripService } from '../logistics/return-trip.service';
import { CUSTOMER_KINDS } from '../logistics/leg-rules';
import { CoverageService } from '../geo/coverage.service';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Legs where the rider meets the customer. */
const CUSTOMER_LEGS: readonly string[] = [...CUSTOMER_KINDS, 'return_pickup', 'replacement_delivery'];

@Injectable()
export class RiderService {
  constructor(
    @InjectRepository(DeliveryTask)
    private readonly tasks: Repository<DeliveryTask>,
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(Hub)
    private readonly hubs: Repository<Hub>,
    private readonly logistics?: LogisticsService,
    private readonly coverage?: CoverageService,
    private readonly returnTrip?: ReturnTripService,
    @Optional() @InjectRepository(DeliveryTaskEvent) private readonly events?: Repository<DeliveryTaskEvent>,
  ) {}

  /**
   * Active riders of a warehouse with their open workload (for dispatch screens). Without `hubId` (admins) every
   * active rider.
   */
  async activeRiders(hubId?: string | null) {
    const riders = await this.users.find({ where: hubId ? { role: 'rider' as const, active: true, hubId } : { role: 'rider' as const, active: true } });
    if (!riders.length) return [];
    const open = await this.tasks.find({ where: { riderId: In(riders.map((r) => r.id)), status: In(['assigned', 'picked_up', 'in_transit']) }, select: ['id', 'riderId'] });
    // R6 / T3: on shift or not, the bag ("7/12") and how long ago the rider was seen, for the Riders page and the Desk.
    const facts = this.returnTrip ? await this.returnTrip.factsOfRiders(riders).catch(() => null) : null;
    return riders.map((r) => ({
      ...(facts?.get(r.id) ?? {}),
      id: r.id,
      name: r.name,
      phone: r.phone,
      hubId: r.hubId ?? null,
      activeTasks: open.filter((t) => t.riderId === r.id).length,
      // Last known position and when it was stored (null = never shared): what "last seen" shows.
      lastLat: r.lastLat ?? null,
      lastLng: r.lastLng ?? null,
      lastPositionAt: r.lastPositionAt ?? null,
    }));
  }

  /** Where a rider works: their home warehouse (rider profile) and the areas it covers. */
  async assignment(riderId: string) {
    const me = await this.users.findOne({ where: { id: riderId } });
    const hub = me?.hubId ? await this.hubs.findOne({ where: { id: me.hubId } }) : null;
    const coverage = hub && this.coverage ? (await this.coverage.forHub(hub.id)).areas : [];
    // R6 / T3: the rider's bag (boxes carried / what the vehicle holds). Null where the service is not wired (older tests).
    const bag = this.returnTrip ? await this.returnTrip.bagOf(riderId).catch(() => null) : null;
    return {
      hub: hub ? { id: hub.id, name: hub.name, city: hub.city, address: hub.address ?? null, lat: hub.lat ?? null, lng: hub.lng ?? null, areaId: hub.areaId ?? null, coverage } : null,
      ...(bag ? { bag } : {}),
    };
  }

  /**
   * Work stats for a rider (grouped counts, not every task in memory). No money here: a rider's per-parcel incentive is
   * `rider:earnings` (IncentivesService). `pickups` / `deliveries` / `parcels` count the parcels the rider has been credited
   * for (box labels scanned in at a warehouse / handed over), from the trace ledger, whether or not incentives are switched on.
   * `completed` counts every finished leg of any kind (customer deliveries, seller pickups, transfers, return legs).
   * "Today" and "the last 7 days" are UTC calendar days (the API stores and compares dates in UTC): the last 7 days are
   * today and the 6 days before it. `delivered` repeats `completed` for app versions that predate work stats.
   */
  async workStats(riderId: string, now: Date = new Date()) {
    const rows = await this.tasks
      .createQueryBuilder('t')
      .select('t.status', 'status')
      .addSelect('t.kind', 'kind')
      .addSelect('COUNT(*)', 'n')
      .where('t.riderId = :riderId', { riderId })
      .groupBy('t.status')
      .addGroupBy('t.kind')
      .getRawMany<{ status: string; kind: string; n: string }>();
    const sum = (list: { n: string }[]) => list.reduce((s, r) => s + Number(r.n), 0);
    const done = rows.filter((r) => r.status === 'delivered');
    const completed = sum(done);
    const failed = sum(rows.filter((r) => r.status === 'failed'));
    const active = sum(rows.filter((r) => r.status !== 'delivered' && r.status !== 'failed'));
    const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const since = (from: Date) => this.tasks.count({ where: { riderId, status: 'delivered', deliveredAt: MoreThanOrEqual(from) } });
    const [completedToday, completedLast7Days] = await Promise.all([since(startOfToday), since(new Date(startOfToday.getTime() - 6 * DAY_MS))]);
    const finished = completed + failed;
    const { pickups, deliveries } = await this.parcelCounts(riderId);
    return {
      totalTasks: sum(rows),
      completed,
      active,
      failed,
      completedToday,
      completedLast7Days,
      successRate: finished > 0 ? Math.round((completed / finished) * 100) : null,
      byKind: DELIVERY_KINDS.map((kind) => ({ kind, count: sum(done.filter((r) => r.kind === kind)) })).filter((k) => k.count > 0),
      pickups,
      deliveries,
      parcels: pickups + deliveries,
      delivered: completed, // deprecated: old clients read this; drop it one release after the work-stats apps ship
    };
  }

  /** Parcels the rider brought to a warehouse and handed over, from the trace ledger (see `countParcels`). Zero where there is no ledger. */
  private async parcelCounts(riderId: string): Promise<{ pickups: number; deliveries: number }> {
    if (!this.events) return { pickups: 0, deliveries: 0 };
    const rows = await this.events.find({ where: { riderId, type: In(['scanned_in', 'delivered']) }, select: { id: true, type: true, kind: true, riderId: true, parcelIds: true, meta: true } });
    return countParcels(
      rows.map((r) => {
        let meta: Record<string, unknown> = {};
        try {
          meta = r.meta ? (JSON.parse(r.meta) as Record<string, unknown>) : {};
        } catch {
          /* a damaged meta counts as none */
        }
        return { type: r.type, kind: r.kind, riderId: r.riderId, parcelIds: r.parcelIds, meta };
      }),
    );
  }

  /** The order lines a customer leg carries, from its cargo (null for a legacy leg that carries the whole order). */
  private static cargoIds(t: DeliveryTask): Set<string> | null {
    if (!t.sellerIds) return null;
    try {
      const v = t.itemsJson ? (JSON.parse(t.itemsJson) as { orderItemId?: string }[]) : [];
      return new Set(v.map((x) => x?.orderItemId).filter((x): x is string => typeof x === 'string'));
    } catch {
      return null;
    }
  }

  /**
   * The rider's task list: ONLY the tasks the warehouse assigned to them (riders never pick from an open pool),
   * each with its leg (`kind`, `from`, `to`) and a snapshot of the order, so the rider app renders in one live call.
   */
  async queue(riderId: string) {
    const rows = await this.tasks.find({ where: { riderId }, order: { createdAt: 'DESC' }, take: 500 });
    const views = this.logistics ? await this.logistics.viewMany(rows) : [];
    const orderIds = [...new Set(rows.map((t) => t.orderId))];
    const orders = orderIds.length ? await this.orders.find({ where: { id: In(orderIds) } }) : [];
    const byId = new Map(orders.map((o) => [o.id, o]));
    // R6 / T3: how many boxes each leg is (its labels, or 1), so the rider app can show the bag "7/12" and keep it live.
    const codes = this.returnTrip ? await this.returnTrip.codesOf(rows).catch(() => new Map<string, string[]>()) : new Map<string, string[]>();
    return rows.map((t, i) => {
      const o = byId.get(t.orderId) ?? null;
      // A customer leg of a split order carries only some of the order's lines: the rider sees those (and that the order is partial).
      const cargo = RiderService.cargoIds(t);
      const live = (o?.items ?? []).filter((x) => x.fulfilment !== 'cancelled');
      const isCustomerLeg = (CUSTOMER_KINDS as readonly string[]).includes(t.kind);
      const items = !o ? [] : isCustomerLeg ? (cargo ? (o.items ?? []).filter((x) => cargo.has(x.id)) : (o.items ?? [])) : CUSTOMER_LEGS.includes(t.kind) || !t.sellerId ? (o.items ?? []) : (o.items ?? []).filter((x) => !x.sellerId || x.sellerId === t.sellerId);
      return {
        ...(views[i] ?? {}),
        boxes: Math.max(1, (codes.get(t.id) ?? []).length),
        boxCodes: codes.get(t.id) ?? [],
        id: t.id,
        orderId: t.orderId,
        orderReference: t.orderReference,
        status: t.status,
        hubId: t.hubId ?? null,
        address: t.address,
        lat: t.lat,
        lng: t.lng,
        pickupAddress: t.pickupAddress,
        attempts: t.attempts,
        failureReason: t.failureReason,
        readyAt: t.readyAt,
        receivedAt: t.receivedAt,
        createdAt: t.createdAt,
        order: o
          ? {
              reference: o.reference,
              // Only the legs that meet the customer show who and where; a pickup or a transfer shows the parcel.
              customerName: CUSTOMER_LEGS.includes(t.kind) ? o.customerName : (o.customerName ?? '').split(' ')[0],
              paymentMethod: o.paymentMethod,
              estimatedDeliveryDate: o.estimatedDeliveryDate ?? null,
              totalUsd: o.totalUsd,
              shippingAddress: CUSTOMER_LEGS.includes(t.kind) ? o.shippingAddress : null,
              items,
              /** True when this leg brings only part of the order (the rest was delivered before, or comes in another leg). */
              partial: isCustomerLeg && !!cargo && cargo.size < live.length,
            }
          : null,
      };
    });
  }
}
