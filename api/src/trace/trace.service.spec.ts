import { DataSource } from 'typeorm';
import { DeliveryTask, DeliveryTaskEvent, ENTITIES, Hub, Order, OrderItem, Parcel, Product, Seller, TransferRun, User, WarehouseException } from '../database/entities';
import { DeliveryService } from '../delivery/delivery.service';
import { DEFAULT_HUB_OPS } from '../logistics/hub-ops-rules';
import { LogisticsService } from '../logistics/logistics.service';
import type { Actor } from '../logistics/logistics.service';
import { RunsService } from '../logistics/runs.service';
import { RoutingService } from '../logistics/routing.service';
import { geoWorld } from '../testing/geo-world';
import { PositionService } from './position.service';
import { TraceService, TraceViewer, decodeCursor, encodeCursor } from './trace.service';

/**
 * The trace ledger on a real (in-memory SQLite) schema: every path that changes a delivery task's status writes exactly one
 * row (two for a hand-over from one rider to another), the writer never blocks a transition, and the reads are scoped.
 */
describe('TraceService (the ledger of every transition)', () => {
  let ds: DataSource;
  let logistics: LogisticsService;
  let delivery: DeliveryService;
  let runs: RunsService;
  let trace: TraceService;
  let positions: PositionService;
  let routing: RoutingService;
  let world: Awaited<ReturnType<typeof geoWorld>>;
  let gombe: Hub;
  let limete: Hub;
  let riderG: User;
  let riderG2: User;
  let riderL: User;
  let sellerG: Seller;
  let shiftStatus: 'on' | 'off' | 'break';
  let seq = 0;
  const notif = { toUser: jest.fn(async () => undefined), toUsers: jest.fn(async () => undefined), toAdmins: jest.fn(async () => undefined), toRole: jest.fn(async () => undefined) };
  const emitter = { toUser: jest.fn(), toRoles: jest.fn(), toRolesOnly: jest.fn(), toHub: jest.fn() };
  const GOMBE_PIN = { lat: -4.3086, lng: 15.3171 };
  const MASINA_PIN = { lat: -4.37, lng: 15.395 };
  const admin: Actor = { id: 'a1', role: 'admin', name: 'Admin', hubId: null, tier: null };
  const staff = (hub: Hub, tier: string): Actor => ({ id: `s-${hub.name.slice(-3)}-${tier}`, role: 'warehouse_staff', name: 'Staff', hubId: hub.id, tier });
  const viewer = (a: Actor): TraceViewer => ({ id: a.id, role: a.role, hubId: a.hubId, tier: a.tier });

  const mkHub = async (name: string, lat: number, lng: number, areaCode: string, cover: string[]) => {
    const hub = await ds.getRepository(Hub).save(ds.getRepository(Hub).create({ name, city: 'Kinshasa', country: 'X', lat, lng, active: true, areaId: (await world.area(areaCode)).id }));
    await world.coverage.assign({ hubId: hub.id, areaIds: await Promise.all(cover.map(async (c) => (await world.area(c)).id)) });
    return hub;
  };
  const mkUser = (role: User['role'], hubId: string | null) => {
    const n = ++seq;
    return ds.getRepository(User).save(ds.getRepository(User).create({ emailHash: `h${n}`, email: `u${n}@t.test`, passwordHash: 'x', name: `${role}${n}`, role, hubId }));
  };
  const place = async (opts: { commune?: string; pin?: { lat: number; lng: number } } = {}) => {
    const n = ++seq;
    const pin = opts.pin ?? GOMBE_PIN;
    const o = await ds.getRepository(Order).save(
      ds.getRepository(Order).create({
        reference: `KOM-${n}`,
        customerId: 'cust1',
        customerName: 'Marie Dubois',
        status: 'confirmed',
        paymentMethod: 'stripe_card',
        totalUsd: 50,
        shippingAddress: JSON.stringify({ line1: '1 Rue', city: 'Kinshasa', commune: opts.commune ?? 'Gombe', geo: pin }),
        items: [Object.assign(new OrderItem(), { productId: `p-${sellerG.id}`, productName: 'Thing', variant: 'Default', qty: 1, priceUsd: 10, sellerId: sellerG.id, sellerName: sellerG.name, fulfilment: 'open' })],
      }),
    );
    const order = (await ds.getRepository(Order).findOne({ where: { id: o.id } }))!;
    const route = await routing.route({ shippingAddress: order.shippingAddress, sellerIds: [sellerG.id] });
    await ds.getRepository(Order).update({ id: order.id }, { destinationHubId: route.destinationHubId, originHubIds: route.originHubIds, originBySeller: route.originBySeller, routeBySeller: route.routeBySeller });
    await logistics.planOrder((await ds.getRepository(Order).findOne({ where: { id: order.id } }))!);
    return (await ds.getRepository(Order).findOne({ where: { id: order.id } }))!;
  };
  const tasksOf = (orderId: string) => ds.getRepository(DeliveryTask).find({ where: { orderId }, order: { createdAt: 'ASC', id: 'ASC' } });
  const fresh = (id: string) => ds.getRepository(DeliveryTask).findOne({ where: { id } }) as Promise<DeliveryTask>;
  /** The ledger rows of a task, oldest first, as `type` (with the rider's name when it matters). */
  const rows = (taskId: string) => ds.getRepository(DeliveryTaskEvent).find({ where: { taskId }, order: { at: 'ASC', id: 'ASC' } });
  const types = async (taskId: string) => (await rows(taskId)).map((r) => r.type);
  /** The pickup of a new order, scanned in at its warehouse: the delivery leg that follows (unassigned) is returned. */
  const toDelivery = async () => {
    const order = await place();
    const [pickup] = await tasksOf(order.id);
    await logistics.assign(pickup.id, riderG.id, admin);
    await ds.getRepository(DeliveryTask).update({ id: pickup.id }, { status: 'picked_up' });
    const { next } = await logistics.onScanIn(pickup.id, pickup.toHubId as string, staff(gombe, 'operator'));
    return { order, pickup, delivery: next[0] };
  };

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: ENTITIES, synchronize: true });
    await ds.initialize();
    const setting: Record<string, string> = {};
    const settings = { all: async () => ({ ...setting }), get: async (k: string) => setting[k] ?? null };
    world = await geoWorld(ds, { settings: () => ({ ...setting }) });
    routing = world.routing;
    trace = new TraceService(ds.getRepository(DeliveryTaskEvent), ds.getRepository(DeliveryTask), ds.getRepository(User), ds.getRepository(Parcel), ds.getRepository('ParcelGroupOrder') as never);
    shiftStatus = 'on';
    positions = new PositionService(ds.getRepository(User), { statusOf: async () => shiftStatus } as never);
    logistics = new LogisticsService(
      ds.getRepository(DeliveryTask), ds.getRepository(Order), ds.getRepository(OrderItem), ds.getRepository(Hub), ds.getRepository(User), ds.getRepository(Seller), ds.getRepository(Product),
      ds.getRepository('AuditLog') as never, routing, world.lanes, notif as never, emitter as never, settings as never, undefined, undefined, undefined, trace,
    );
    runs = new RunsService(
      ds.getRepository(TransferRun), ds.getRepository(DeliveryTask), ds.getRepository(User), ds.getRepository(Hub), ds.getRepository(WarehouseException),
      ds.getRepository('AuditLog') as never, logistics, notif as never, emitter as never, undefined, trace,
    );
    delivery = new DeliveryService(ds.getRepository(DeliveryTask), ds.getRepository(Order), emitter as never, settings as never, logistics, runs, undefined, trace, positions);
    gombe = await mkHub('Entrepôt Kinshasa', -4.3105, 15.3136, 'CD-KN-GOM', ['CD-KN']);
    limete = await mkHub('Entrepôt Limete', -4.354, 15.347, 'CD-KN-LMT', ['CD-KN-D-MAM', 'CD-KN-D-TSH']);
    riderG = await mkUser('rider', gombe.id);
    riderG2 = await mkUser('rider', gombe.id);
    riderL = await mkUser('rider', limete.id);
    sellerG = await ds.getRepository(Seller).save(
      ds.getRepository(Seller).create({ name: 'Gombe Seller', status: 'approved', pickupAddress: 'Gombe street', pickupLat: -4.3152, pickupLng: 15.3098, originHubId: gombe.id, pickupAreaId: (await world.area('CD-KN-GOM')).id }),
    );
    jest.clearAllMocks();
  });
  afterEach(async () => ds.destroy());

  describe('hand-overs', () => {
    it('assigning writes one `assigned` row; giving the leg to another rider writes `unassigned` (naming the next rider) then `assigned`; the same rider again writes nothing', async () => {
      const order = await place();
      const [pickup] = await tasksOf(order.id);
      expect(await rows(pickup.id)).toHaveLength(0); // making a task is not a transition
      await logistics.assign(pickup.id, riderG.id, admin);
      expect((await rows(pickup.id)).map((r) => [r.type, r.riderId, r.actorId, r.actorRole])).toEqual([['assigned', riderG.id, 'a1', 'admin']]);
      await logistics.assign(pickup.id, riderG.id, admin);
      expect(await types(pickup.id)).toEqual(['assigned']);
      await logistics.assign(pickup.id, riderG2.id, staff(gombe, 'supervisor'));
      const r = await rows(pickup.id);
      expect(r.map((x) => [x.type, x.riderId])).toEqual([['assigned', riderG.id], ['unassigned', riderG.id], ['assigned', riderG2.id]]);
      expect(JSON.parse(r[1].meta as string)).toEqual({ nextRiderId: riderG2.id });
      expect(JSON.parse(r[2].meta as string)).toEqual({ previousRiderId: riderG.id });
      expect(r[2].at.getTime()).toBeGreaterThan(r[1].at.getTime()); // the pair keeps its order
      expect(r.every((x) => x.hubId === gombe.id && x.orderReference === order.reference && x.kind === 'pickup')).toBe(true);
    });

    it('the automatic assignment is recorded as the system', async () => {
      const order = await place();
      const [pickup] = await tasksOf(order.id);
      (logistics as unknown as { hubOps: unknown }).hubOps = { ops: async () => ({ ...DEFAULT_HUB_OPS, autoAssign: true, workStart: '00:00', workEnd: '23:59', workDays: [1, 2, 3, 4, 5, 6, 7] }) };
      const given = await logistics.autoAssign(pickup);
      expect(given?.status).toBe('assigned');
      expect((await rows(pickup.id)).map((r) => [r.type, r.actorId, r.actorRole])).toEqual([['assigned', 'system:auto-assign', 'system']]);
    });
  });

  describe('a rider moves the leg', () => {
    it('picked_up, in_transit and failed write one row each, by the rider, with their last position when it is recent', async () => {
      const { delivery: d } = await toDelivery();
      await logistics.assign(d.id, riderG.id, staff(gombe, 'supervisor'));
      await ds.getRepository(User).update({ id: riderG.id }, { lastLat: -4.31, lastLng: 15.32, lastPositionAt: new Date() });
      await delivery.updateStatus(d.id, 'picked_up', riderG.id);
      await delivery.updateStatus(d.id, 'in_transit', riderG.id);
      await delivery.updateStatus(d.id, 'failed', riderG.id, 'Customer not reachable');
      const r = await rows(d.id);
      expect(r.map((x) => x.type)).toEqual(['assigned', 'picked_up', 'in_transit', 'failed']);
      expect(r[0]).toMatchObject({ lat: null, lng: null }); // assigned by the desk: no rider position
      for (const x of r.slice(1)) expect(x).toMatchObject({ riderId: riderG.id, actorId: riderG.id, actorRole: 'rider', lat: -4.31, lng: 15.32 });
      expect(r[3].reason).toBe('Customer not reachable');
      // another attempt opens as a new task: still nothing written for it
      const again = await logistics.reopen(await fresh(d.id));
      expect(await rows(again.id)).toHaveLength(0);
    });

    it('a position older than 30 minutes is not attached', async () => {
      const { delivery: d } = await toDelivery();
      await logistics.assign(d.id, riderG.id, staff(gombe, 'supervisor'));
      await ds.getRepository(User).update({ id: riderG.id }, { lastLat: -4.31, lastLng: 15.32, lastPositionAt: new Date(Date.now() - 31 * 60_000) });
      await delivery.updateStatus(d.id, 'picked_up', riderG.id);
      expect((await rows(d.id)).find((x) => x.type === 'picked_up')).toMatchObject({ lat: null, lng: null });
    });

    it('delivered writes one row; a repeated tap and a refused move write nothing', async () => {
      const { delivery: d } = await toDelivery();
      await logistics.assign(d.id, riderG.id, staff(gombe, 'supervisor'));
      await delivery.updateStatus(d.id, 'picked_up', riderG.id);
      await delivery.updateStatus(d.id, 'in_transit', riderG.id);
      await delivery.updateStatus(d.id, 'delivered', riderG.id);
      await delivery.updateStatus(d.id, 'delivered', riderG.id); // a retry after a lost answer
      await expect(delivery.updateStatus(d.id, 'picked_up', riderG.id)).rejects.toThrow();
      await expect(delivery.updateStatus(d.id, 'in_transit', riderG2.id)).rejects.toThrow('Delivery task not found.');
      expect(await types(d.id)).toEqual(['assigned', 'picked_up', 'in_transit', 'delivered']);
    });

    it('staff handing the parcel to the rider at the warehouse writes `picked_up` by the staff member', async () => {
      const { delivery: d } = await toDelivery();
      await logistics.assign(d.id, riderG.id, staff(gombe, 'supervisor'));
      await logistics.scanOut(d.id, gombe.id, staff(gombe, 'operator'));
      expect((await rows(d.id)).map((x) => [x.type, x.actorRole, x.riderId])).toEqual([['assigned', 'warehouse_staff', riderG.id], ['picked_up', 'warehouse_staff', riderG.id]]);
    });

    it('a leg that ends at a warehouse is `scanned_in` by the staff member, once', async () => {
      const order = await place();
      const [pickup] = await tasksOf(order.id);
      await logistics.assign(pickup.id, riderG.id, admin);
      await delivery.updateStatus(pickup.id, 'picked_up', riderG.id);
      await logistics.onScanIn(pickup.id, pickup.toHubId as string, staff(gombe, 'operator'));
      await expect(logistics.onScanIn(pickup.id, pickup.toHubId as string, staff(gombe, 'operator'))).rejects.toThrow();
      const r = await rows(pickup.id);
      expect(r.map((x) => x.type)).toEqual(['assigned', 'picked_up', 'scanned_in']);
      expect(r[2]).toMatchObject({ riderId: riderG.id, actorRole: 'warehouse_staff' });
    });
  });

  describe('closing a leg without a rider move', () => {
    it('returning a parcel to its seller writes `returned`, once', async () => {
      const { delivery: d } = await toDelivery();
      await logistics.returnToSeller(d.id, staff(gombe, 'supervisor'));
      const r = await rows(d.id);
      expect(r.map((x) => [x.type, x.actorRole, x.reason])).toEqual([['returned', 'warehouse_staff', 'Returned to seller']]);
    });

    it('cancelling an order voids every open leg with one `voided` row each; a seller cancelling does the same for their legs', async () => {
      const a = await place();
      const [pa] = await tasksOf(a.id);
      await logistics.assign(pa.id, riderG.id, admin);
      await logistics.voidOrderTasks(a.id);
      expect((await rows(pa.id)).map((x) => [x.type, x.riderId, x.reason])).toEqual([['assigned', riderG.id, null], ['voided', riderG.id, 'Order cancelled']]);
      await logistics.voidOrderTasks(a.id); // nothing is open any more
      expect(await types(pa.id)).toEqual(['assigned', 'voided']);
      const b = await place();
      const [pb] = await tasksOf(b.id);
      await logistics.onSellerCancelled(b.id, [sellerG.id]);
      expect((await rows(pb.id)).map((x) => [x.type, x.riderId, x.reason])).toEqual([['voided', null, 'Seller cancelled']]);
    });
  });

  describe('transfer runs', () => {
    const waiting = async (n: number) => {
      const out: DeliveryTask[] = [];
      for (let i = 0; i < n; i++) {
        const order = await place({ commune: 'Masina', pin: MASINA_PIN });
        const [pickup] = await tasksOf(order.id);
        await logistics.assign(pickup.id, riderG.id, admin);
        await ds.getRepository(DeliveryTask).update({ id: pickup.id }, { status: 'picked_up' });
        out.push(...(await logistics.onScanIn(pickup.id, pickup.toHubId as string, staff(gombe, 'operator'))).next.filter((t) => t.kind === 'transfer'));
      }
      return out;
    };

    it('assign, dispatch, on the road, receive: one row per parcel per step, by the right person', async () => {
      const legs = await waiting(2);
      const ids = legs.map((t) => t.id);
      const sup = staff(gombe, 'supervisor');
      const run = await runs.create(sup, { toHubId: limete.id, taskIds: ids });
      for (const id of ids) expect(await rows(id)).toHaveLength(0); // joined a run with no driver: nobody held them, nobody lost them
      await runs.assign(sup, { runId: run.id, riderId: riderG.id });
      for (const id of ids) expect((await rows(id)).map((x) => [x.type, x.riderId, x.actorId])).toEqual([['assigned', riderG.id, sup.id]]);
      await runs.assign(sup, { runId: run.id, riderId: riderG.id }); // same driver again
      for (const id of ids) expect(await types(id)).toEqual(['assigned']);
      await runs.dispatch(sup, { runId: run.id });
      for (const id of ids) expect((await rows(id)).slice(1).map((x) => [x.type, x.actorId])).toEqual([['picked_up', sup.id]]);
      // the driver taps one parcel: both are on the road, one row each, neither twice
      await delivery.updateStatus(ids[0], 'in_transit', riderG.id);
      for (const id of ids) expect((await types(id)).filter((t) => t === 'in_transit')).toHaveLength(1);
      expect((await rows(ids[0])).find((x) => x.type === 'in_transit')!.actorRole).toBe('rider');
      expect((await rows(ids[1])).find((x) => x.type === 'in_transit')!.actorRole).toBe('rider');
      await runs.receive(staff(limete, 'operator'), { runId: run.id });
      for (const id of ids) expect(await types(id)).toEqual(['assigned', 'picked_up', 'in_transit', 'scanned_in']);
    });

    it('taking a parcel out of a run that has a driver writes `unassigned` for the driver; a parcel that never arrives is `voided` when the run closes', async () => {
      const legs = await waiting(2);
      const sup = staff(gombe, 'supervisor');
      const run = await runs.create(sup, { toHubId: limete.id, taskIds: legs.map((t) => t.id) });
      await runs.assign(sup, { runId: run.id, riderId: riderG.id });
      await runs.update(sup, { runId: run.id, removeTaskIds: [legs[0].id] });
      expect((await rows(legs[0].id)).map((x) => [x.type, x.riderId])).toEqual([['assigned', riderG.id], ['unassigned', riderG.id]]);
      expect((await rows(legs[0].id))[1].reason).toBe('Removed from run');
      await runs.dispatch(sup, { runId: run.id });
      await runs.close(admin, { runId: run.id });
      const r = await rows(legs[1].id);
      expect(r.map((x) => x.type)).toEqual(['assigned', 'picked_up', 'voided']);
      expect(r[2].reason).toMatch(/^Parcel missing from run TR-/);
    });
  });

  describe('parcels', () => {
    it('carries the labels of the leg (count and codes), 1 when it has none, and notes label sets shared by several orders', async () => {
      const order = await place();
      const [pickup] = await tasksOf(order.id);
      await logistics.assign(pickup.id, riderG.id, admin);
      expect((await rows(pickup.id))[0]).toMatchObject({ parcelCount: 1, parcelIds: null });
      for (const n of [1, 2]) await ds.getRepository(Parcel).save(ds.getRepository(Parcel).create({ code: `PKG-AAAAAAA${n}`, orderId: order.id, sellerId: sellerG.id, boxNo: n, boxCount: 2, liveSlot: `x:${sellerG.id}:${n}` }));
      await ds.getRepository(Parcel).save(ds.getRepository(Parcel).create({ code: 'PKG-VOIDED11', orderId: order.id, sellerId: sellerG.id, voidedAt: new Date() }));
      await delivery.updateStatus(pickup.id, 'picked_up', riderG.id);
      const row = (await rows(pickup.id)).find((x) => x.type === 'picked_up')!;
      expect(row.parcelCount).toBe(2);
      expect(JSON.parse(row.parcelIds as string)).toEqual(['PKG-AAAAAAA1', 'PKG-AAAAAAA2']);
    });
  });

  describe('best effort', () => {
    it('a ledger that cannot be written never blocks a transition', async () => {
      const { delivery: d } = await toDelivery();
      await logistics.assign(d.id, riderG.id, staff(gombe, 'supervisor'));
      jest.spyOn(ds.getRepository(DeliveryTaskEvent), 'save').mockRejectedValue(new Error('disk full'));
      jest.spyOn(ds.getRepository(DeliveryTaskEvent), 'create').mockImplementation(() => {
        throw new Error('broken');
      });
      const moved = await delivery.updateStatus(d.id, 'picked_up', riderG.id);
      expect(moved.status).toBe('picked_up');
      expect(await trace.record({ task: moved, type: 'in_transit' })).toBeNull();
    });
  });

  describe('reading', () => {
    const journey = async () => {
      const { order, pickup, delivery: d } = await toDelivery();
      await logistics.assign(d.id, riderG.id, staff(gombe, 'supervisor'));
      await delivery.updateStatus(d.id, 'picked_up', riderG.id);
      await delivery.updateStatus(d.id, 'in_transit', riderG.id);
      await delivery.updateStatus(d.id, 'delivered', riderG.id);
      return { order, pickup, d };
    };
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const period = () => ({ from: day(new Date(Date.now() - 86_400_000)), to: day(new Date(Date.now() + 86_400_000)) });

    it('a task reads oldest first with names; an order reads every leg; the warehouse of another hub is refused', async () => {
      const { order, d } = await journey();
      const page = await trace.list(viewer(admin), { taskId: d.id });
      expect(page.items.map((i) => i.type)).toEqual(['assigned', 'picked_up', 'in_transit', 'delivered']);
      expect(page.items[0]).toMatchObject({ riderName: riderG.name, actorId: staff(gombe, 'supervisor').id, orderReference: order.reference });
      expect(page.items[1].actorName).toBe(riderG.name);
      expect(page.nextCursor).toBeNull();
      const all = await trace.list(viewer(admin), { orderId: order.id });
      expect(new Set(all.items.map((i) => i.kind))).toEqual(new Set(['pickup', 'delivery']));
      expect((await trace.list(viewer(staff(gombe, 'operator')), { orderId: order.id })).items).toHaveLength(all.items.length);
      expect((await trace.list(viewer(staff(limete, 'operator')), { orderId: order.id })).items).toEqual([]);
      await expect(trace.list(viewer(staff(limete, 'operator')), { taskId: d.id })).rejects.toThrow('This task belongs to another warehouse.');
      await expect(trace.list(viewer(admin), { taskId: 'nope' })).rejects.toThrow('Delivery task not found.');
      await expect(trace.list(viewer(admin), {})).rejects.toThrow('Choose a task, an order or a rider.');
      await expect(trace.list({ id: 'x', role: 'seller' }, { taskId: d.id })).rejects.toThrow('Not allowed.');
      await expect(trace.list({ id: 'x', role: 'admin_marketing' }, { taskId: d.id })).rejects.toThrow('Not allowed.');
    });

    it('a rider over a period is for supervisors and managers of that rider\'s warehouse and the desk admins; newest first, in pages that join up', async () => {
      const { d } = await journey();
      const q = { riderId: riderG.id, ...period() };
      await expect(trace.list(viewer(staff(gombe, 'operator')), q)).rejects.toThrow("Only supervisors and managers can see a rider's history.");
      await expect(trace.list(viewer(staff(limete, 'supervisor')), q)).rejects.toThrow('This rider belongs to another warehouse.');
      await expect(trace.list(viewer(admin), { riderId: 'nope', ...period() })).rejects.toThrow('Rider not found.');
      await expect(trace.list(viewer(admin), { riderId: riderG.id })).rejects.toThrow('Choose a period.');
      const everything = (await trace.list(viewer(staff(gombe, 'supervisor')), { ...q, limit: 100 })).items;
      expect(everything.length).toBeGreaterThanOrEqual(6);
      expect(everything.map((i) => i.at.getTime())).toEqual([...everything.map((i) => i.at.getTime())].sort((a, b) => b - a));
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const p: Awaited<ReturnType<TraceService['list']>> = await trace.list(viewer(admin), { ...q, limit: 3, cursor });
        seen.push(...p.items.map((i) => i.id));
        cursor = p.nextCursor;
        pages++;
      } while (cursor);
      expect(pages).toBe(Math.ceil(everything.length / 3));
      expect(seen).toEqual(everything.map((i) => i.id));
      // only some types, and a period with nothing in it
      expect((await trace.list(viewer(admin), { ...q, types: ['delivered'] })).items.map((i) => i.type)).toEqual(['delivered']);
      expect((await trace.list(viewer(admin), { riderId: riderG.id, from: '2020-01-01', to: '2020-01-02' })).items).toEqual([]);
      expect(d.id).toBeTruthy();
    });

    it('the rider\'s own history holds only their rows', async () => {
      await journey();
      const mine = await trace.history(riderG.id, { types: ['picked_up', 'delivered', 'scanned_in', 'failed'] });
      expect(mine.items.every((i) => i.riderId === riderG.id)).toBe(true);
      expect(mine.items.map((i) => i.type)).toEqual(expect.arrayContaining(['delivered', 'picked_up', 'scanned_in']));
      expect(mine.items.some((i) => i.type === 'assigned')).toBe(false);
      expect((await trace.history(riderG2.id, {})).items).toEqual([]);
      expect((await trace.history(riderG.id, { from: '2020-01-01', to: '2020-01-02' })).items).toEqual([]);
    });

    it('exports one rider and period as a CSV in the language asked, oldest first', async () => {
      await journey();
      const fr = await trace.exportRider(viewer(staff(gombe, 'manager')), { riderId: riderG.id, ...period() }, 'fr');
      expect(fr.filename).toMatch(/^trace-rider\d+-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv$/);
      const lines = fr.csv.replace(/^﻿/, '').trim().split('\r\n');
      expect(lines[0]).toBe('Heure (UTC),Livreur,Commande,Étape,Événement,Colis,Codes des colis,Latitude,Longitude,Fait par,Motif,Reconstitué à partir des heures de la tâche');
      expect(lines.length - 1).toBe(fr.rows);
      expect(lines.some((l) => l.includes('Livrée'))).toBe(true);
      const en = await trace.exportRider(viewer(admin), { riderId: riderG.id, ...period() }, 'en');
      expect(en.csv).toContain('Delivered');
      expect(en.truncated).toBe(false);
      await expect(trace.exportRider(viewer(staff(gombe, 'operator')), { riderId: riderG.id, ...period() }, 'en')).rejects.toThrow('Only supervisors and managers');
    });

    it('cursors round-trip and garbage is ignored', () => {
      const at = new Date('2026-11-29T10:00:00.123Z');
      expect(decodeCursor(encodeCursor({ at, id: 'abc' }))).toEqual({ at, id: 'abc' });
      for (const bad of [undefined, null, '', 'x', 42, Buffer.from('nope').toString('base64url')]) expect(decodeCursor(bad)).toBeNull();
    });
  });

  describe('rider position', () => {
    const lastOf = async (id: string) => ds.getRepository(User).findOne({ where: { id }, select: { id: true, lastLat: true, lastLng: true, lastPositionAt: true } });
    const t0 = new Date('2026-11-29T10:00:00Z');

    it('is stored while clocked in, throttled to 15 seconds or 30 metres, and refused when off shift or on a break', async () => {
      expect(await positions.record(riderG.id, -4.31, 15.31, { needShift: true, now: t0 })).toEqual({ recorded: true });
      expect(await lastOf(riderG.id)).toMatchObject({ lastLat: -4.31, lastLng: 15.31 });
      // 5 seconds later, 5 metres away: not written
      expect(await positions.record(riderG.id, -4.31004, 15.31, { needShift: true, now: new Date(t0.getTime() + 5000) })).toEqual({ recorded: false, reason: 'throttled' });
      expect((await lastOf(riderG.id))!.lastPositionAt!.getTime()).toBe(t0.getTime());
      // 5 seconds later but 100 metres away: written
      expect(await positions.record(riderG.id, -4.3109, 15.31, { needShift: true, now: new Date(t0.getTime() + 5000) })).toEqual({ recorded: true });
      // standing still for 15 seconds: written
      expect(await positions.record(riderG.id, -4.3109, 15.31, { needShift: true, now: new Date(t0.getTime() + 20_000) })).toEqual({ recorded: true });
      shiftStatus = 'off';
      expect(await positions.record(riderL.id, -4.35, 15.34, { needShift: true, now: t0 })).toEqual({ recorded: false, reason: 'off_shift' });
      shiftStatus = 'break';
      expect(await positions.record(riderL.id, -4.35, 15.34, { needShift: true, now: t0 })).toEqual({ recorded: false, reason: 'break' });
      expect(await lastOf(riderL.id)).toMatchObject({ lastLat: null, lastPositionAt: null });
      // the position of an open task needs no shift
      expect(await positions.record(riderL.id, -4.35, 15.34, { needShift: false, now: t0 })).toEqual({ recorded: true });
    });

    it('refuses nonsense, and anyone who is not an active rider', async () => {
      for (const bad of [[91, 0], [0, 181], ['x', 'y'], [null, null], [undefined, 1], [NaN, 1]]) expect(await positions.record(riderG.id, bad[0], bad[1], { needShift: true })).toEqual({ recorded: false, reason: 'invalid' });
      const staffUser = await mkUser('warehouse_staff', gombe.id);
      expect(await positions.record(staffUser.id, -4.3, 15.3, { needShift: false })).toEqual({ recorded: false, reason: 'not_rider' });
      await ds.getRepository(User).update({ id: riderG.id }, { active: false });
      expect(await positions.record(riderG.id, -4.3, 15.3, { needShift: false })).toEqual({ recorded: false, reason: 'not_rider' });
    });

    it('the position of an open task (delivery:location) updates the rider as well, and the task row keeps its own lat/lng', async () => {
      const { delivery: d } = await toDelivery();
      await logistics.assign(d.id, riderG.id, staff(gombe, 'supervisor'));
      await delivery.updateLocation(d.id, riderG.id, -4.32, 15.33);
      expect(await lastOf(riderG.id)).toMatchObject({ lastLat: -4.32, lastLng: 15.33 });
      expect(await fresh(d.id)).toMatchObject({ lat: -4.32, lng: 15.33 });
      // not the rider's task: nothing moves
      await delivery.updateLocation(d.id, riderG2.id, -1, -1);
      expect(await lastOf(riderG2.id)).toMatchObject({ lastLat: null });
    });
  });
});
