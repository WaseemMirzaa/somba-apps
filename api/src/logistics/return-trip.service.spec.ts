import { DataSource } from 'typeorm';
import { AuditLog, DeliveryKind, DeliveryStatus, DeliveryTask, ENTITIES, Hub, HubOpsSettings, Order, OrderItem, Parcel, Product, RiderShift, RiderVehicle, Seller, User } from '../database/entities';
import { recordingEmitter } from '../testing/test-db';
import { Actor, LogisticsService } from './logistics.service';
import { HubOpsSettingsService } from './hub-ops-settings.service';
import { ReturnTripService } from './return-trip.service';
import { WarehouseOpsGateway } from './warehouse-ops.gateway';
import { WarehouseOpsJob } from './warehouse-ops.job';
import { AgedParcelsService } from './aged-parcels.service';
import { OpsAnalyticsService } from './ops-analytics.service';
import { TraceService } from '../trace/trace.service';

/**
 * Return-trip pickups on a real (in-memory SQLite) schema: `near_rider` auto-assignment, the trigger after a rider's last customer leg,
 * the sweep, the suggestions and what the assign modal shows. Pins are placed in km from one point so distances are easy to read.
 */
describe('return-trip pickups', () => {
  let ds: DataSource;
  let emitter: ReturnType<typeof recordingEmitter>;
  let settings: HubOpsSettingsService;
  let trip: ReturnTripService;
  let logistics: LogisticsService;
  let hub: Hub;
  let other: Hub;
  let seq = 0;
  const notif = { toUser: jest.fn(async (_id: string, _n: unknown) => undefined as unknown), toUsers: jest.fn(async () => undefined), toAdmins: jest.fn(async () => undefined) };

  const NOW = new Date('2026-11-02T09:00:00Z'); // Monday 10:00 in Kinshasa
  const ORIGIN = { lat: -4.3, lng: 15.3 };
  /** A point `km` north of the origin (0.01 degree of latitude is about 1.11 km). */
  const north = (km: number) => ({ lat: ORIGIN.lat + km / 111.19, lng: ORIGIN.lng });
  const admin = (): Actor => ({ id: 'adm', role: 'admin', name: 'Admin', hubId: null, tier: null });
  const staff = (h: Hub, tier: string): Actor => ({ id: `s-${tier}-${h.id}`, role: 'warehouse_staff', name: `Staff ${tier}`, hubId: h.id, tier });

  const mkHub = (name: string) => ds.getRepository(Hub).save(ds.getRepository(Hub).create({ name, city: 'Kinshasa', country: 'CD', lat: -4.31, lng: 15.31 }));
  const mkUser = (hubId: string | null, extra: Partial<User> = {}) => {
    const n = ++seq;
    return ds.getRepository(User).save(ds.getRepository(User).create({ emailHash: `h${n}`, email: `u${n}@t.test`, passwordHash: 'x', name: `Rider ${n}`, role: 'rider', hubId, ...extra }));
  };
  /** A rider on shift (unless `shift` is false) whose last position is `km` north of the origin and `minsAgo` old. */
  const mkRider = async (name: string, km: number | null, opts: { shift?: boolean | 'break'; minsAgo?: number; vehicle?: string | null; hubId?: string } = {}) => {
    const pos = km === null ? {} : { lastLat: north(km).lat, lastLng: north(km).lng, lastPositionAt: new Date(NOW.getTime() - (opts.minsAgo ?? 1) * 60_000) };
    const r = await mkUser(opts.hubId ?? hub.id, { name, ...pos });
    if (opts.shift !== false) {
      await ds.getRepository(RiderShift).save(ds.getRepository(RiderShift).create({ riderId: r.id, openRiderId: r.id, hubId: r.hubId, startedAt: new Date(NOW.getTime() - 3_600_000), breakMinutes: 0, breakStartedAt: opts.shift === 'break' ? new Date(NOW.getTime() - 60_000) : null }));
    }
    if (opts.vehicle) await ds.getRepository(RiderVehicle).save(ds.getRepository(RiderVehicle).create({ riderId: r.id, type: opts.vehicle }));
    return r;
  };
  const mkSeller = (name: string, km: number | null) =>
    ds.getRepository(Seller).save(ds.getRepository(Seller).create({ name, status: 'approved', pickupAddress: `${name} street`, pickupLat: km === null ? null : north(km).lat, pickupLng: km === null ? null : north(km).lng }));
  const mkTask = async (over: Partial<DeliveryTask> = {}) => {
    const t = await ds.getRepository(DeliveryTask).save(
      ds.getRepository(DeliveryTask).create({ orderId: `o${++seq}`, orderReference: `KOM-${seq}`, kind: 'pickup' as DeliveryKind, status: 'unassigned' as DeliveryStatus, hubId: hub.id, toHubId: hub.id, ...over }),
    );
    return ds.getRepository(DeliveryTask).findOneByOrFail({ id: t.id });
  };
  /** A seller pickup waiting at `km`, with the seller's package marked ready by default. */
  const mkPickup = async (km: number, over: Partial<DeliveryTask> = {}) => mkTask({ sellerId: (await mkSeller(`Seller ${++seq}`, km)).id, readyAt: new Date(NOW.getTime() - 600_000), ...over });
  /** A customer delivery a rider holds, ending `km` north. */
  const mkDelivery = (riderId: string, km: number, status: DeliveryStatus = 'in_transit') =>
    mkTask({ kind: 'delivery', status, riderId, fromHubId: hub.id, toHubId: null, address: JSON.stringify({ line1: 'x', geo: north(km) }) });
  const reload = (t: DeliveryTask) => ds.getRepository(DeliveryTask).findOneByOrFail({ id: t.id });
  const nearOn = (patch: object = {}) => settings.update(admin(), hub.id, { autoAssign: true, autoAssignRule: 'near_rider', ...patch });
  const boxes = (orderId: string, sellerId: string | null, n: number, label = 'P') =>
    Promise.all(Array.from({ length: n }, (_, i) => ds.getRepository(Parcel).save(ds.getRepository(Parcel).create({ code: `${label}-${orderId}-${i}`.slice(0, 16), orderId, sellerId, boxNo: i + 1, boxCount: n }))));

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: ENTITIES, synchronize: true });
    await ds.initialize();
    emitter = recordingEmitter();
    jest.clearAllMocks();
    hub = await mkHub('Entrepôt Gombe');
    other = await mkHub('Entrepôt Limete');
    settings = new HubOpsSettingsService(ds.getRepository(HubOpsSettings), ds.getRepository(Hub), ds.getRepository(AuditLog), emitter as never);
    trip = new ReturnTripService(
      ds.getRepository(User),
      ds.getRepository(DeliveryTask),
      ds.getRepository(RiderShift),
      ds.getRepository(RiderVehicle),
      ds.getRepository(Seller),
      ds.getRepository(Hub),
      ds.getRepository(Order),
      ds.getRepository(Parcel),
      ds.getRepository('ParcelGroupOrder') as never,
      settings,
    );
    const traceSvc = undefined as unknown as TraceService;
    logistics = new LogisticsService(
      ds.getRepository(DeliveryTask),
      ds.getRepository(Order),
      ds.getRepository(OrderItem),
      ds.getRepository(Hub),
      ds.getRepository(User),
      ds.getRepository(Seller),
      ds.getRepository(Product),
      ds.getRepository(AuditLog),
      {} as never,
      {} as never,
      notif as never,
      emitter as never,
      undefined,
      undefined,
      settings,
      undefined,
      traceSvc,
      trip,
    );
  });
  afterEach(async () => {
    jest.useRealTimers();
    await ds.destroy();
  });

  // ── R7 / F2: the bag is never overfilled by ANY auto-assigned leg kind ──────────
  describe('bag capacity on every auto-assigned leg kind', () => {
    const KINDS: DeliveryKind[] = ['return_to_seller', 'replacement_delivery', 'delivery', 'pickup', 'return_pickup', 'express'];
    const fill = async (riderId: string, n: number) => {
      for (let i = 0; i < n; i++) await mkTask({ kind: 'delivery', status: 'assigned', riderId, fromHubId: hub.id, toHubId: null });
    };
    const leg = (kind: DeliveryKind, over: Partial<DeliveryTask> = {}) => mkTask({ kind, readyAt: new Date(NOW.getTime() - 600_000), fromHubId: hub.id, ...over });
    /** A service whose parcel labels say orders `a` and `b` are siblings (one label set). */
    const withSiblings = (pairs: Record<string, string[]>) =>
      new LogisticsService(ds.getRepository(DeliveryTask), ds.getRepository(Order), ds.getRepository(OrderItem), ds.getRepository(Hub), ds.getRepository(User), ds.getRepository(Seller), ds.getRepository(Product), ds.getRepository(AuditLog), {} as never, {} as never, notif as never, emitter as never, undefined, undefined, settings, { siblingOrderIds: async (id: string) => pairs[id] ?? [] } as never, undefined as never, trip);

    for (const rule of ['least_busy', 'near_rider'] as const) {
      for (const kind of KINDS) {
        it(`${rule}: a ${kind} leg is not given to a rider whose bag is full, and goes to one with room`, async () => {
          await settings.update(admin(), hub.id, { autoAssign: true, autoAssignRule: rule });
          const full = await mkRider('Full', 0.1, { vehicle: 'bicycle' });
          await fill(full.id, 12);
          const t = await leg(kind, kind === 'pickup' || kind === 'return_pickup' ? { sellerId: (await mkSeller('S', 0)).id } : {});
          expect(await logistics.autoAssign(t, NOW)).toBeNull();
          expect((await reload(t)).status).toBe('unassigned');
          expect(await logistics.autoAssignWaiting(NOW)).toBe(0); // the sweep neither
          const spare = await mkRider('Spare', 0.2);
          expect((await logistics.autoAssign(t, NOW))?.riderId).toBe(spare.id);
        });
      }
    }

    it('the sweep stops giving a rider return_to_seller legs once the bag is full (no 16/12)', async () => {
      await settings.update(admin(), hub.id, { autoAssign: true });
      const r = await mkRider('Only', null, { vehicle: 'bicycle' });
      for (let i = 0; i < 16; i++) await leg('return_to_seller');
      expect(await logistics.autoAssignWaiting(NOW)).toBe(12);
      expect((await trip.bagOf(r.id, NOW)).label).toBe('12/12');
      expect(await ds.getRepository(DeliveryTask).count({ where: { status: 'unassigned', kind: 'return_to_seller' } })).toBe(4);
    });

    it('manual assignment by staff may go over the bag (the warning stays, nothing blocks)', async () => {
      const full = await mkRider('Full', 0.1, { vehicle: 'bicycle' });
      await fill(full.id, 12);
      const t = await leg('return_to_seller');
      expect((await logistics.assign(t.id, full.id, admin())).riderId).toBe(full.id);
      expect((await trip.bagOf(full.id, NOW)).label).toBe('13/12');
    });

    it('siblings that would overflow are not auto-given (keep boxes together): none of the group is assigned', async () => {
      await settings.update(admin(), hub.id, { autoAssign: true });
      const r = await mkRider('Tight', 0.1, { vehicle: 'bicycle' });
      await fill(r.id, 11);
      const a = await leg('delivery', { orderId: 'a' });
      const b = await leg('delivery', { orderId: 'b' });
      const svc = withSiblings({ a: ['b'], b: ['a'] });
      expect(await svc.autoAssign(a, NOW)).toBeNull(); // 11 + 2 > 12: the pair stays for the desk
      expect((await reload(a)).status).toBe('unassigned');
      expect((await reload(b)).status).toBe('unassigned');
      const roomy = await mkRider('Roomy', 0.2, { vehicle: 'car' });
      expect((await svc.autoAssign(a, NOW))?.riderId).toBe(roomy.id);
      expect((await reload(b)).riderId).toBe(roomy.id); // together
    });

    it('the return trip leaves a pickup and its siblings for the desk when they would overflow together', async () => {
      await nearOn();
      const r = await mkRider('Tight', 0.1, { vehicle: 'bicycle' });
      await fill(r.id, 11);
      const seller = await mkSeller('S', 0.3);
      const a = await leg('pickup', { orderId: 'a', sellerId: seller.id });
      const b = await leg('pickup', { orderId: 'b', sellerId: seller.id });
      const svc = withSiblings({ a: ['b'], b: ['a'] });
      expect(await svc.returnTripSweep(NOW)).toBe(0);
      expect((await reload(a)).status).toBe('unassigned');
      expect((await reload(b)).status).toBe('unassigned');
    });
  });

  // ── the rule near_rider ────────────────────────────────────────────────────
  describe('auto-assignment with near_rider', () => {
    it('gives a ready seller pickup to the nearest clocked-in rider within the radius', async () => {
      await nearOn();
      const far = await mkRider('Far', 2.5);
      const near = await mkRider('Near', 0.8);
      await mkRider('Mid', 1.6);
      const t = await mkPickup(0);
      expect((await logistics.autoAssign(t, NOW))?.riderId).toBe(near.id);
      expect((await reload(t)).status).toBe('assigned');
      expect(far.id).not.toBe(near.id);
      expect(await ds.getRepository(AuditLog).count({ where: { action: 'task.assigned' } })).toBe(1);
    });

    it('waits for the seller to mark the package ready; once ready it is assigned (also by the sweep)', async () => {
      await nearOn();
      const r = await mkRider('Near', 0.5);
      const t = await mkPickup(0, { readyAt: null });
      expect(await logistics.autoAssign(t, NOW)).toBeNull();
      expect(await logistics.autoAssignWaiting(NOW)).toBe(0);
      await ds.getRepository(DeliveryTask).update({ id: t.id }, { readyAt: NOW });
      expect(await logistics.autoAssignWaiting(NOW)).toBe(1);
      expect((await reload(t)).riderId).toBe(r.id);
    });

    it('the seller marking the package ready gives the pickup out at once (the tell-tale of near_rider), and tells the desk', async () => {
      // `markSellerReady` has no clock of its own: stop the date at NOW (only the date; timers keep running).
      jest.useFakeTimers({ now: NOW, doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
      await nearOn();
      const near = await mkRider('Near', 0.4);
      await mkRider('Far', 2.5);
      const seller = await mkSeller('Ready Store', 0);
      const t = await mkTask({ sellerId: seller.id, readyAt: null });
      expect(await logistics.autoAssign(t, NOW)).toBeNull();
      await logistics.markSellerReady(t.orderId, [seller.id]);
      const row = await reload(t);
      expect(row.readyAt).not.toBeNull();
      expect(row.riderId).toBe(near.id);
      jest.useRealTimers();
    });

    it('under least_busy a pickup is still assigned before it is ready (nothing changed)', async () => {
      await settings.update(admin(), hub.id, { autoAssign: true });
      const r = await mkRider('Only', null);
      const t = await mkPickup(0, { readyAt: null });
      expect((await logistics.autoAssign(t, NOW))?.riderId).toBe(r.id);
    });

    it('falls back to the least busy rider when nobody is within the radius', async () => {
      await nearOn({ returnTripRadiusKm: 1 });
      const busy = await mkRider('Busy', 0.5);
      const free = await mkRider('Free', 4);
      await mkDelivery(busy.id, 9);
      await mkDelivery(busy.id, 9.5);
      const t = await mkPickup(1.7); // busy is 1.2 km away (its stops are far), free is 2.3: both outside 1 km
      expect((await logistics.autoAssign(t, NOW))?.riderId).toBe(free.id);
    });

    it('does not offer a pickup to a rider who is off shift or on a break', async () => {
      await nearOn();
      const off = await mkRider('Off', 0.1, { shift: false });
      const brk = await mkRider('Break', 0.2, { shift: 'break' });
      const on = await mkRider('On', 2.4);
      const t = await mkPickup(0);
      expect((await logistics.autoAssign(t, NOW))?.riderId).toBe(on.id);
      expect([off.id, brk.id]).not.toContain((await reload(t)).riderId);
      // with nobody on shift near, the least busy rider (any) gets it, as before
      const t2 = await mkPickup(0);
      await ds.getRepository(RiderShift).delete({ riderId: on.id });
      expect(await logistics.autoAssign(t2, NOW)).not.toBeNull();
    });

    it('a stale position falls back to the last stop of the rider’s open legs', async () => {
      await nearOn();
      const stale = await mkRider('Stale', 0.1, { minsAgo: 90 }); // seen 90 minutes ago: not "where they are"
      await mkDelivery(stale.id, 0.6);
      const farFresh = await mkRider('Far', 2.8);
      const t = await mkPickup(0.4);
      expect((await logistics.autoAssign(t, NOW))?.riderId).toBe(stale.id); // 0.2 km from the stop, the stale pin is ignored
      expect(farFresh.id).not.toBe(stale.id);
    });

    it('a stale position and no open leg means no distance: the rider is not picked as nearest', async () => {
      await nearOn();
      const stale = await mkRider('Stale', 0.1, { minsAgo: 90 });
      const fresh = await mkRider('Fresh', 2.9);
      const t = await mkPickup(0);
      const near = await trip.nearestFor(t, await settings.ops(hub.id), NOW);
      expect(near?.rider.id).toBe(fresh.id);
      expect(stale.id).not.toBe(fresh.id);
    });

    it('does not pick a rider whose bag is full, and the fallback never overfills one either', async () => {
      await nearOn();
      const full = await mkRider('Full', 0.1, { vehicle: 'bicycle' });
      for (let i = 0; i < 12; i++) await mkTask({ kind: 'delivery', status: 'assigned', riderId: full.id, fromHubId: hub.id, toHubId: null });
      expect((await trip.bagOf(full.id, NOW)).label).toBe('12/12');
      const t = await mkPickup(0);
      expect(await logistics.autoAssign(t, NOW)).toBeNull(); // the only rider has a full bag: it waits for the desk
      expect((await reload(t)).status).toBe('unassigned');
      const spare = await mkRider('Spare', 2.5);
      expect((await logistics.autoAssign(t, NOW))?.riderId).toBe(spare.id);
    });

    it('counts a leg by its box labels: 5 boxes need room for 5', async () => {
      await nearOn();
      const r = await mkRider('Near', 0.1, { vehicle: 'bicycle' });
      for (let i = 0; i < 9; i++) await mkTask({ kind: 'delivery', status: 'assigned', riderId: r.id, fromHubId: hub.id, toHubId: null });
      const seller = await mkSeller('Big', 0);
      const t = await mkTask({ sellerId: seller.id, readyAt: NOW });
      await boxes(t.orderId, seller.id, 5);
      expect(await trip.boxesOf(t)).toBe(5);
      expect(await logistics.autoAssign(t, NOW)).toBeNull(); // 9 + 5 > 12
      await ds.getRepository(Parcel).delete({ orderId: t.orderId });
      await boxes(t.orderId, seller.id, 3);
      expect((await logistics.autoAssign(t, NOW))?.riderId).toBe(r.id); // 9 + 3 = 12
    });

    it('takes the bag size from the vehicle and the warehouse settings, and 12 for a rider with no vehicle', async () => {
      await nearOn({ bagCapacity: { motorbike: 20 } });
      const none = await mkRider('None', null);
      const van = await mkRider('Van', null, { vehicle: 'van' });
      const moto = await mkRider('Moto', null, { vehicle: 'motorbike' });
      expect((await trip.bagOf(none.id)).capacity).toBe(12);
      expect((await trip.bagOf(van.id)).capacity).toBe(200);
      expect((await trip.bagOf(moto.id)).capacity).toBe(20);
    });

    it('a return pickup goes to the rider nearest the customer, and does not wait for a ready time', async () => {
      await nearOn();
      const near = await mkRider('Near', 0.5);
      await mkRider('Far', 2.7);
      const t = await mkTask({ kind: 'return_pickup', address: JSON.stringify({ line1: 'x', geo: north(0) }), readyAt: null });
      expect((await logistics.autoAssign(t, NOW))?.riderId).toBe(near.id);
    });

    it('leaves express, transfers and customer deliveries on least_busy (and express still waits for ready)', async () => {
      await nearOn();
      const near = await mkRider('Near', 0.1);
      const busyFar = await mkRider('Idle', 2.9);
      await mkDelivery(near.id, 5);
      const seller = await mkSeller('S', 0);
      const express = await mkTask({ kind: 'express', sellerId: seller.id, readyAt: NOW, toHubId: null, fromHubId: null });
      expect((await logistics.autoAssign(express, NOW))?.riderId).toBe(busyFar.id); // the idle one, not the nearest
      const notReady = await mkTask({ kind: 'express', sellerId: seller.id, readyAt: null });
      expect(await logistics.autoAssign(notReady, NOW)).toBeNull();
      const delivery = await mkTask({ kind: 'delivery', fromHubId: hub.id, toHubId: null });
      expect((await logistics.autoAssign(delivery, NOW))?.riderId).toBe(busyFar.id);
      const transfer = await mkTask({ kind: 'transfer', fromHubId: hub.id, toHubId: other.id });
      expect(await logistics.autoAssign(transfer, NOW)).toBeNull(); // planned into runs, untouched
    });

    it('does nothing with auto-assignment off, outside working hours, or for a pickup in a run', async () => {
      await settings.update(admin(), hub.id, { autoAssignRule: 'near_rider' });
      await mkRider('Near', 0.1);
      const t = await mkPickup(0);
      expect(await logistics.autoAssign(t, NOW)).toBeNull();
      await nearOn();
      expect(await logistics.autoAssign(t, new Date('2026-11-02T20:00:00Z'))).toBeNull();
      expect(await logistics.autoAssign(await mkPickup(0, { runId: 'run-1' }), NOW)).toBeNull();
    });
  });

  // ── the trigger after a rider's last customer leg ─────────────────────────
  describe('after a rider finishes their last customer leg', () => {
    it('adds the ready pickups near them, nearest first, with ONE notice for the batch', async () => {
      await nearOn();
      const rider = await mkRider('Ann', 0.2);
      const done = await mkDelivery(rider.id, 0.2, 'delivered');
      const a = await mkPickup(0.5);
      const b = await mkPickup(1.4);
      const tooFar = await mkPickup(6);
      const notReady = await mkPickup(0.3, { readyAt: null });
      expect(await logistics.onRiderFinished(rider.id, done, NOW)).toBe(2);
      expect((await reload(a)).riderId).toBe(rider.id);
      expect((await reload(b)).riderId).toBe(rider.id);
      expect((await reload(tooFar)).status).toBe('unassigned');
      expect((await reload(notReady)).status).toBe('unassigned');
      const calls = notif.toUser.mock.calls.filter(([id]) => id === rider.id);
      expect(calls).toHaveLength(1);
      expect(calls[0][1]).toMatchObject({ title: 'Pickups near you', body: '2 pickups near you were added to your round', type: 'task', fr: { body: '2 enlèvements près de vous ont été ajoutés à votre tournée' } });
      expect(await ds.getRepository(AuditLog).count({ where: { action: 'task.assigned', actor: 'Auto-assignment' } })).toBe(2);
    });

    it('does nothing while the rider still has another customer leg open', async () => {
      await nearOn();
      const rider = await mkRider('Ann', 0.2);
      const done = await mkDelivery(rider.id, 0.2, 'delivered');
      await mkDelivery(rider.id, 1, 'assigned');
      const p = await mkPickup(0.5);
      expect(await logistics.onRiderFinished(rider.id, done, NOW)).toBe(0);
      expect((await reload(p)).status).toBe('unassigned');
    });

    it('does not fill a bag past its capacity', async () => {
      await nearOn();
      const rider = await mkRider('Ann', 0.2, { vehicle: 'bicycle' });
      const done = await mkDelivery(rider.id, 0.2, 'delivered');
      for (let i = 0; i < 10; i++) await mkTask({ kind: 'return_to_seller', status: 'picked_up', riderId: rider.id, fromHubId: hub.id, toHubId: null });
      const a = await mkPickup(0.5);
      const b = await mkPickup(0.7);
      const c = await mkPickup(0.9);
      expect(await logistics.onRiderFinished(rider.id, done, NOW)).toBe(2); // 10 + 1 + 1 = 12, the third does not fit
      expect([(await reload(a)).status, (await reload(b)).status, (await reload(c)).status]).toEqual(['assigned', 'assigned', 'unassigned']);
    });

    it('is idempotent: a second call finds nothing left, and the rider hears once', async () => {
      await nearOn();
      const rider = await mkRider('Ann', 0.2);
      const done = await mkDelivery(rider.id, 0.2, 'delivered');
      await mkPickup(0.5);
      expect(await logistics.onRiderFinished(rider.id, done, NOW)).toBe(1);
      expect(await logistics.onRiderFinished(rider.id, done, NOW)).toBe(0);
      expect(notif.toUser.mock.calls.filter(([id]) => id === rider.id)).toHaveLength(1);
    });

    it('two triggers at once give each pickup to one rider only', async () => {
      await nearOn();
      const one = await mkRider('Ann', 0.2);
      const two = await mkRider('Ben', 0.3);
      const d1 = await mkDelivery(one.id, 0.2, 'delivered');
      const d2 = await mkDelivery(two.id, 0.3, 'delivered');
      const p = await mkPickup(0.4);
      const [x, y] = await Promise.all([logistics.onRiderFinished(one.id, d1, NOW), logistics.onRiderFinished(two.id, d2, NOW)]);
      expect(x + y).toBe(1);
      expect([one.id, two.id]).toContain((await reload(p)).riderId);
      expect(await ds.getRepository(AuditLog).count({ where: { action: 'task.assigned' } })).toBe(1);
    });

    it('with near_rider off the pickups stay on the desk as suggestions, and the desk is told to refresh', async () => {
      await settings.update(admin(), hub.id, { autoAssign: true }); // least_busy
      const rider = await mkRider('Ann', 0.2);
      const done = await mkDelivery(rider.id, 0.2, 'delivered');
      const p = await mkPickup(0.5);
      expect(await logistics.onRiderFinished(rider.id, done, NOW)).toBe(0);
      expect((await reload(p)).status).toBe('unassigned');
      expect(emitter.sent.some((e) => e.to === `hub:${hub.id}` && e.event === 'pickupSuggestions:changed')).toBe(true);
      const [s] = await trip.suggestions(hub.id, null, NOW);
      expect(s).toMatchObject({ riderId: rider.id });
      expect(s.pickups.map((x) => x.taskId)).toEqual([p.id]);
    });

    it('suggests a return pickup with a readable customer address, never the raw JSON', async () => {
      await mkRider('Ann', 0.2);
      const shippingAddress = JSON.stringify({ line1: '5 Rue X', commune: 'Gombe', city: 'Kinshasa', phone: '+243111', geo: north(0.5) });
      const order = (await ds.getRepository(Order).save({ reference: 'KOM-RET1', customerId: 'c1', customerName: 'Mireille K.', shippingAddress } as never)) as unknown as Order;
      const r = await mkTask({ kind: 'return_pickup', orderId: order.id, address: null, readyAt: null });
      const [s] = await trip.suggestions(hub.id, null, NOW);
      const p = s.pickups.find((x) => x.taskId === r.id)!;
      expect(p).toMatchObject({ kind: 'return_pickup', address: '5 Rue X, Gombe, Kinshasa', customerName: 'Mireille K.', area: 'Gombe', readyAt: null });
      expect(JSON.stringify(p)).not.toContain('+243111');
    });

    it('also fires for a pickup-less warehouse closed for the day (nothing assigned outside working hours)', async () => {
      await nearOn();
      const rider = await mkRider('Ann', 0.2);
      const done = await mkDelivery(rider.id, 0.2, 'delivered');
      const p = await mkPickup(0.5);
      expect(await logistics.onRiderFinished(rider.id, done, new Date('2026-11-02T20:00:00Z'))).toBe(0);
      expect((await reload(p)).status).toBe('unassigned');
    });

    it('ignores a finished pickup or transfer (only a customer leg frees the rider for a return trip)', async () => {
      await nearOn();
      const rider = await mkRider('Ann', 0.2);
      const pk = await mkTask({ kind: 'pickup', status: 'delivered', riderId: rider.id });
      const p = await mkPickup(0.5);
      expect(await logistics.onRiderFinished(rider.id, pk, NOW)).toBe(0);
      expect((await reload(p)).status).toBe('unassigned');
    });

    it('uses the finished leg’s stop when the rider’s own position is stale', async () => {
      await nearOn();
      const rider = await mkRider('Ann', 9, { minsAgo: 120 });
      const done = await mkDelivery(rider.id, 0.2, 'delivered');
      const p = await mkPickup(0.5);
      expect(await logistics.onRiderFinished(rider.id, done, NOW)).toBe(1);
      expect((await reload(p)).riderId).toBe(rider.id);
    });
  });

  // ── the sweep ──────────────────────────────────────────────────────────────
  describe('the warehouse sweep', () => {
    const job = () => new WarehouseOpsJob({ sweep: async () => ({ checked: 0, alerted: 0, skipped: 0 }) } as never, logistics);

    it('offers waiting ready pickups to riders near them, and a second pass changes nothing', async () => {
      await settings.update(admin(), hub.id, { autoAssign: true, autoAssignRule: 'near_rider' });
      const r = await mkRider('Ann', 0.3);
      const p = await mkPickup(0.6);
      expect(await job().run(NOW, ['return_trip'])).toMatchObject({ returnTrip: 1 });
      expect((await reload(p)).riderId).toBe(r.id);
      expect(await job().run(NOW, ['return_trip'])).toMatchObject({ returnTrip: 0 });
    });

    it('runs before the least-busy step, so a nearby rider beats the idle one', async () => {
      await settings.update(admin(), hub.id, { autoAssign: true, autoAssignRule: 'near_rider', returnTripRadiusKm: 1 });
      const near = await mkRider('Near', 0.3);
      await mkDelivery(near.id, 0.3);
      const idleFar = await mkRider('Idle', 6);
      const p = await mkPickup(0.6);
      await job().run(NOW);
      expect((await reload(p)).riderId).toBe(near.id);
      expect(idleFar.id).not.toBe(near.id);
    });

    it('leaves a warehouse on least_busy alone', async () => {
      await settings.update(admin(), hub.id, { autoAssign: true });
      await mkRider('Ann', 0.3);
      const p = await mkPickup(0.6);
      expect(await job().run(NOW, ['return_trip'])).toMatchObject({ returnTrip: 0 });
      expect((await reload(p)).status).toBe('unassigned');
    });
  });

  // ── suggestions and the assign modal ───────────────────────────────────────
  describe('suggestions and the assign modal', () => {
    it('lists, per rider on shift, the ready unassigned pickups in the radius with km, boxes, seller and ready time', async () => {
      const rider = await mkRider('Ann', 0.2);
      await mkRider('Off', 0.2, { shift: false });
      const seller = await mkSeller('Mama Ngozi', 1);
      const p = await mkTask({ sellerId: seller.id, readyAt: new Date('2026-11-02T08:30:00Z') });
      await boxes(p.orderId, seller.id, 3);
      await mkPickup(0, { readyAt: null }); // not ready: never suggested
      await mkPickup(8); // out of the radius
      await mkPickup(0.1, { status: 'assigned', riderId: rider.id }); // taken
      const out = await trip.suggestions(hub.id, null, NOW);
      expect(out.map((r) => r.riderName)).toEqual(['Ann']);
      expect(out[0]).toMatchObject({ riderId: rider.id, shift: 'on', bag: '1/12', bagLoad: 1, bagCapacity: 12 }); // the taken pickup is in the bag
      expect(out[0].pickups).toHaveLength(1); // only Mama Ngozi's: the not-ready, the far and the taken ones are left out
      const mine = out[0].pickups.find((x) => x.taskId === p.id)!;
      expect(mine).toMatchObject({ sellerName: 'Mama Ngozi', boxes: 3, from: 'position', kind: 'pickup' });
      expect(mine.km).toBeCloseTo(0.8, 1);
      expect(new Date(mine.readyAt as Date).toISOString()).toBe('2026-11-02T08:30:00.000Z');
    });

    it('for one rider asked by id returns an entry even when nothing is near', async () => {
      const rider = await mkRider('Ann', 0.2);
      const out = await trip.suggestions(hub.id, rider.id, NOW);
      expect(out).toHaveLength(1);
      expect(out[0].pickups).toEqual([]);
    });

    it('the assign modal rows carry on-shift, bag, distance to the pickup point and last-seen age', async () => {
      const near = await mkRider('Near', 0.5, { minsAgo: 4, vehicle: 'bicycle' });
      const off = await mkRider('Off', null, { shift: false });
      await mkDelivery(near.id, 9);
      const t = await mkPickup(0);
      const rows = await logistics.ridersFor(t, NOW);
      const n = rows.find((r) => r.id === near.id)!;
      expect(n).toMatchObject({ activeTasks: 1, onShift: true, shift: 'on', bag: '1/12', bagLoad: 1, bagCapacity: 12, distanceFrom: 'position', lastSeenSeconds: 240 });
      expect(n.distanceKm).toBeCloseTo(0.5, 1);
      expect(rows.find((r) => r.id === off.id)).toMatchObject({ onShift: false, shift: 'off', distanceKm: null, lastSeenSeconds: null });
    });
  });

  // ── permissions on the event ───────────────────────────────────────────────
  describe('warehouse:pickupSuggestions', () => {
    const sock = (a: Actor) => ({ data: { user: { id: a.id, role: a.role, name: a.name } } }) as never;
    let gw: WarehouseOpsGateway;
    const ASOF = { asOf: NOW.toISOString() };
    beforeEach(async () => {
      gw = new WarehouseOpsGateway(
        settings,
        { sweep: async () => ({}) } as unknown as AgedParcelsService,
        {} as unknown as OpsAnalyticsService,
        logistics,
        new WarehouseOpsJob({ sweep: async () => ({}) } as never, logistics),
        ds.getRepository(User),
        trip,
      );
    });
    const seed = async (a: Actor) => {
      if (a.role === 'warehouse_staff') await ds.getRepository(User).save(ds.getRepository(User).create({ id: a.id, emailHash: a.id, email: `${a.id}@t.test`, passwordHash: 'x', name: a.name, role: 'warehouse_staff', hubId: a.hubId, warehouseTier: a.tier as never }));
    };

    it('a supervisor and a manager of the warehouse and the desk admins read it; an operator is refused', async () => {
      const rider = await mkRider('Ann', 0.2);
      const p = await mkPickup(0.5);
      for (const a of [staff(hub, 'supervisor'), staff(hub, 'manager')]) {
        await seed(a);
        const r = (await gw.pickupSuggestions(sock(a), ASOF)) as { ok: boolean; data: { riders: { riderId: string; pickups: { taskId: string }[] }[]; radiusKm: number; rule: string } };
        expect(r.ok).toBe(true);
        expect(r.data).toMatchObject({ radiusKm: 3, rule: 'least_busy' });
        expect(r.data.riders[0]).toMatchObject({ riderId: rider.id });
        expect(r.data.riders[0].pickups[0].taskId).toBe(p.id);
      }
      const adm = (await gw.pickupSuggestions(sock(admin()), { hubId: hub.id, ...ASOF })) as { ok: boolean };
      expect(adm.ok).toBe(true);
      const op = staff(hub, 'operator');
      await seed(op);
      expect(await gw.pickupSuggestions(sock(op), {})).toEqual({ ok: false, error: 'Only supervisors and managers can assign riders.' });
    });

    it('refuses a rider of another warehouse, other admin roles and other roles; an admin must name a warehouse', async () => {
      const foreign = await mkRider('Zed', 0.1, { hubId: other.id });
      const sup = staff(hub, 'supervisor');
      await seed(sup);
      expect(await gw.pickupSuggestions(sock(sup), { riderId: foreign.id })).toEqual({ ok: false, error: 'This rider belongs to another warehouse.' });
      expect(await gw.pickupSuggestions(sock(sup), { riderId: 'nope' })).toEqual({ ok: false, error: 'Rider not found.' });
      expect(await gw.pickupSuggestions(sock({ id: 'f', role: 'admin_finance', name: 'F', hubId: null, tier: null }), { hubId: hub.id })).toMatchObject({ ok: false });
      expect(await gw.pickupSuggestions(sock({ id: 'r1', role: 'rider', name: 'R', hubId: hub.id, tier: null }), {})).toMatchObject({ ok: false });
      expect(await gw.pickupSuggestions(sock(admin()), {})).toEqual({ ok: false, error: 'Choose a warehouse.' });
      // an admin naming a rider finds the warehouse from the rider
      const r = (await gw.pickupSuggestions(sock(admin()), { riderId: foreign.id, ...ASOF })) as { ok: boolean; data: { hubId: string } };
      expect(r.data.hubId).toBe(other.id);
    });
  });

  // ── settings ───────────────────────────────────────────────────────────────
  describe('settings', () => {
    it('defaults to least_busy, 3 km and the agreed bags; saves a rule, radius and bag sizes, audited', async () => {
      const v = await settings.view(hub.id);
      expect(v).toMatchObject({ autoAssignRule: 'least_busy', returnTripRadiusKm: 3, bagCapacity: { bicycle: 12, scooter: 12, motorbike: 12, car: 40, van: 200, truck: 200, other: 12 } });
      const out = await settings.update(staff(hub, 'manager'), hub.id, { autoAssignRule: 'near_rider', returnTripRadiusKm: 5.5, bagCapacity: { bicycle: 8 } });
      expect(out).toMatchObject({ autoAssignRule: 'near_rider', returnTripRadiusKm: 5.5, bagCapacity: { bicycle: 8, car: 40 } });
      expect(await settings.ops(hub.id)).toMatchObject({ autoAssignRule: 'near_rider', returnTripRadiusKm: 5.5, bagCapacity: { bicycle: 8, van: 200 } });
      const [log] = await ds.getRepository(AuditLog).find({ where: { action: 'hub.settings.updated' } });
      expect(log.detail).toContain('returnTripRadiusKm 3 -> 5.5');
      expect(log.detail).toContain('autoAssignRule');
    });

    it('rejects a radius outside 0.5 to 50, a bad rule and a bad capacity', async () => {
      await expect(settings.update(admin(), hub.id, { returnTripRadiusKm: 0.1 })).rejects.toThrow(/Return-trip radius/);
      await expect(settings.update(admin(), hub.id, { returnTripRadiusKm: 60 })).rejects.toThrow(/Return-trip radius/);
      await expect(settings.update(admin(), hub.id, { autoAssignRule: 'random' })).rejects.toThrow(/Auto-assignment rule/);
      await expect(settings.update(admin(), hub.id, { bagCapacity: { bicycle: -2 } })).rejects.toThrow(/Bag capacity/);
      expect(await ds.getRepository(HubOpsSettings).count()).toBe(0);
    });
  });
});
