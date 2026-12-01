import { DataSource, FindOptionsWhere } from 'typeorm';
import { AuditLog, DeliveryTask, DeliveryTaskEvent, ENTITIES, Hub, HubOpsSettings, Notification, Parcel, RiderEarning, Setting, User } from '../database/entities';
import { TraceService } from '../trace/trace.service';
import { IncentivesService, PayViewer } from './incentives.service';

/**
 * The per-parcel incentives on a real (in-memory SQLite) schema: what each ledger event credits, that nothing is credited twice,
 * the warehouse override, the voids, and the finance side (approve, pay, void, export) with who may do what.
 */
describe('IncentivesService', () => {
  let ds: DataSource;
  let trace: TraceService;
  let svc: IncentivesService;
  let hub: Hub;
  let hub2: Hub;
  let rider: User;
  let rider2: User;
  let seq = 0;
  const notices: { userId: string; title: string; body: string; type?: string }[] = [];
  const notifications = { toUser: jest.fn(async (userId: string, n: { title: string; body: string; type?: string }) => void notices.push({ userId, ...n })) };
  const emitter = { toUser: jest.fn(), toRoles: jest.fn(), toHub: jest.fn() };
  const admin: PayViewer = { id: 'a1', role: 'admin', name: 'Admin' };
  const finance: PayViewer = { id: 'f1', role: 'admin_finance', name: 'Fiona' };
  const manager = (h: Hub): PayViewer => ({ id: 'm1', role: 'warehouse_staff', name: 'Manager', hubId: h.id, tier: 'manager' });

  const setting = (key: string, value: string) => ds.getRepository(Setting).save({ key, value });
  const turnOn = async (pickup = '0.25', delivery = '0.5') => {
    await setting('riderIncentivesEnabled', 'true');
    await setting('riderRatePickupUsd', pickup);
    await setting('riderRateDeliveryUsd', delivery);
  };
  const mkHub = (name: string) => ds.getRepository(Hub).save(ds.getRepository(Hub).create({ name, city: 'Kinshasa', country: 'X', lat: -4.3, lng: 15.3, active: true }));
  const mkRider = (hubId: string, name: string) => {
    const n = ++seq;
    return ds.getRepository(User).save(ds.getRepository(User).create({ emailHash: `h${n}`, email: `r${n}@t.test`, passwordHash: 'x', name, role: 'rider', hubId }));
  };
  /** A ledger row, saved the way TraceService.record does, then handed to the hook. */
  const row = async (type: DeliveryTaskEvent['type'], kind: DeliveryTask['kind'], o: { riderId?: string | null; codes?: string[]; taskId?: string; ref?: string; hubId?: string | null; meta?: Record<string, unknown>; at?: Date; reason?: string } = {}) => {
    const n = ++seq;
    const codes = o.codes ?? [];
    const saved = await ds.getRepository(DeliveryTaskEvent).save(
      ds.getRepository(DeliveryTaskEvent).create({
        taskId: o.taskId ?? `task-${n}`,
        orderId: `order-${n}`,
        orderReference: o.ref ?? `KOM-${n}`,
        kind,
        type,
        riderId: o.riderId === undefined ? rider.id : o.riderId,
        actorId: null,
        actorRole: 'system',
        hubId: o.hubId === undefined ? hub.id : o.hubId,
        parcelCount: Math.max(1, codes.length),
        parcelIds: codes.length ? JSON.stringify(codes) : null,
        meta: o.meta ? JSON.stringify(o.meta) : null,
        reason: o.reason ?? null,
        at: o.at ?? new Date(Date.parse('2026-11-25T10:00:00Z') + n * 1000),
      }),
    );
    await svc.onEvent(saved);
    return saved;
  };
  const lines = (where: FindOptionsWhere<RiderEarning> = {}) => ds.getRepository(RiderEarning).find({ where, order: { earnedAt: 'ASC', basis: 'ASC' } });
  const compact = async () => (await lines()).map((l) => [l.basis, l.parcels, l.amountUsd, l.status].join(':'));

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: ENTITIES, synchronize: true });
    await ds.initialize();
    const repo = <T extends object>(e: new () => T) => ds.getRepository(e);
    trace = new TraceService(repo(DeliveryTaskEvent), repo(DeliveryTask), repo(User), repo(Parcel), ds.getRepository('ParcelGroupOrder') as never);
    svc = new IncentivesService(repo(RiderEarning), repo(Setting), repo(HubOpsSettings), repo(Hub), repo(User), repo(AuditLog), trace, notifications as never, emitter as never);
    svc.onModuleInit();
    hub = await mkHub('Entrepôt Kinshasa');
    hub2 = await mkHub('Entrepôt Limete');
    rider = await mkRider(hub.id, 'Awa');
    rider2 = await mkRider(hub.id, 'Bako');
    notices.length = 0;
    jest.clearAllMocks();
  });
  afterEach(async () => ds.destroy());

  describe('crediting', () => {
    it('is off by default: nothing is credited and nothing is written', async () => {
      await row('scanned_in', 'pickup', { codes: ['A'] });
      await row('delivered', 'delivery', { codes: ['B'] });
      expect(await lines()).toHaveLength(0);
      await setting('riderRatePickupUsd', '1');
      await setting('riderRateDeliveryUsd', '1');
      await row('delivered', 'delivery', { codes: ['C'] }); // rates alone are not the switch
      await setting('riderIncentivesEnabled', 'false');
      await row('delivered', 'delivery', { codes: ['D'] });
      expect(await lines()).toHaveLength(0);
    });

    it('a pickup earns on the scan-in only, per box, at the pickup rate, with the rate snapshot', async () => {
      await turnOn('0.25', '0.5');
      await row('picked_up', 'pickup', { codes: ['A', 'B'] });
      expect(await lines()).toHaveLength(0);
      const scan = await row('scanned_in', 'pickup', { codes: ['A', 'B'] });
      const [l] = await lines();
      expect(l).toMatchObject({ riderId: rider.id, hubId: hub.id, traceEventId: scan.id, taskId: scan.taskId, orderReference: scan.orderReference, kind: 'pickup', basis: 'pickup', parcels: 2, rateUsd: 0.25, amountUsd: 0.5, status: 'pending' });
      expect(JSON.parse(l.codes as string)).toEqual(['A', 'B']);
      await setting('riderRatePickupUsd', '9'); // a later change never edits an earned line
      expect((await lines())[0]).toMatchObject({ rateUsd: 0.25, amountUsd: 0.5 });
    });

    it('a delivery earns at the handover; failed attempts earn nothing; a retry that succeeds earns once', async () => {
      await turnOn();
      await row('picked_up', 'delivery', { codes: ['A', 'B', 'C'] });
      await row('failed', 'delivery', { codes: ['A', 'B', 'C'] });
      expect(await lines()).toHaveLength(0);
      await row('delivered', 'delivery', { codes: ['A', 'B', 'C'] }); // the retry leg, a new task
      expect(await compact()).toEqual(['delivery:3:1.5:pending']);
    });

    it('an express handover earns BOTH a pickup and a delivery from the one event', async () => {
      await turnOn('0.25', '0.5');
      const e = await row('delivered', 'express', { codes: ['A', 'B'] });
      const l = await lines();
      expect(l.map((x) => [x.basis, x.parcels, x.amountUsd, x.traceEventId])).toEqual([['delivery', 2, 1, e.id], ['pickup', 2, 0.5, e.id]]);
    });

    it('transfers, hand-overs, rebuilt rows, hand-closed legs and a leg nobody held earn nothing', async () => {
      await turnOn();
      await row('scanned_in', 'transfer', { codes: ['T1'] });
      await row('scanned_in', 'return_transfer', { codes: ['T2'] });
      await row('assigned', 'delivery', { codes: ['A'] });
      await row('delivered', 'delivery', { codes: ['B'], meta: { backfilled: true } });
      await row('delivered', 'delivery', { codes: ['C'], meta: { manual: true } });
      await row('delivered', 'delivery', { codes: ['D'], riderId: null });
      await row('voided', 'delivery', { codes: ['E'] });
      await row('returned', 'delivery', { codes: ['F'] });
      expect(await lines()).toHaveLength(0);
    });

    it('return pickup earns the pickup rate, return to seller and replacement the delivery rate', async () => {
      await turnOn('0.25', '0.5');
      await row('scanned_in', 'return_pickup', { codes: ['R1'] });
      await row('delivered', 'return_to_seller', { codes: ['R2'] });
      await row('delivered', 'replacement_delivery', { codes: ['R3'] });
      expect(await compact()).toEqual(['pickup:1:0.25:pending', 'delivery:1:0.5:pending', 'delivery:1:0.5:pending']);
    });

    it('a leg with no label counts one parcel', async () => {
      await turnOn();
      await row('delivered', 'delivery');
      expect(await compact()).toEqual(['delivery:1:0.5:pending']);
    });

    it('a replayed event never credits twice (the event + basis is the key)', async () => {
      await turnOn();
      const e = await row('delivered', 'express', { codes: ['A'] });
      await svc.onEvent(e);
      await svc.onEvent(e);
      expect(await lines()).toHaveLength(2); // pickup + delivery, once each
      await expect(ds.getRepository(RiderEarning).save(ds.getRepository(RiderEarning).create({ ...(await lines())[0], id: undefined as never }))).rejects.toThrow(/UNIQUE|unique/i);
    });

    it('a muted hook (the demo seed) credits nothing and claws nothing back, even with incentives on; an unmuted instance still does', async () => {
      await turnOn();
      const other = new IncentivesService(ds.getRepository(RiderEarning), ds.getRepository(Setting), ds.getRepository(HubOpsSettings), ds.getRepository(Hub), ds.getRepository(User), ds.getRepository(AuditLog), trace, notifications as never, emitter as never);
      svc.mute();
      await row('delivered', 'delivery', { codes: ['A'] });
      expect(await lines()).toHaveLength(0);
      const e = await row('delivered', 'delivery', { codes: ['B'] });
      await other.onEvent(e); // another process / instance (the running API) is not muted
      expect(await compact()).toEqual(['delivery:1:0.5:pending']);
      // A void (a reversed delivery) is ignored by the muted instance too.
      await row('voided', 'delivery', { taskId: e.taskId, reason: 'x', meta: { reversal: true } });
      expect(await compact()).toEqual(['delivery:1:0.5:pending']);
    });

    it('concurrent identical events still credit once', async () => {
      await turnOn();
      const e = await row('delivered', 'delivery', { codes: ['A'] });
      await ds.getRepository(RiderEarning).clear();
      await Promise.all([svc.onEvent(e), svc.onEvent(e), svc.onEvent(e)]);
      expect(await lines()).toHaveLength(1);
    });

    it('the sibling orders of one label set repeat the same boxes: each box is counted once per rider, leg kind and basis', async () => {
      await turnOn('0.25', '0.5');
      await row('delivered', 'delivery', { codes: ['A', 'B'], meta: { sharedBy: 3 } });
      await row('delivered', 'delivery', { codes: ['A', 'B'], meta: { sharedBy: 3 } });
      await row('delivered', 'delivery', { codes: ['A', 'B'], meta: { sharedBy: 3 } });
      expect(await compact()).toEqual(['delivery:2:1:pending']);
      await row('scanned_in', 'pickup', { codes: ['A', 'B'], meta: { sharedBy: 3 } });
      await row('scanned_in', 'pickup', { codes: ['A', 'B'], meta: { sharedBy: 3 } });
      expect((await lines({ basis: 'pickup' })).map((l) => l.parcels)).toEqual([2]);
    });

    it('a sibling that carries one more box is credited that box only', async () => {
      await turnOn();
      await row('delivered', 'delivery', { codes: ['A', 'B'] });
      await row('delivered', 'delivery', { codes: ['A', 'B', 'C'] });
      expect((await lines()).map((l) => l.parcels)).toEqual([2, 1]);
    });

    it('another rider carrying the same code is credited on their own; so is another leg kind', async () => {
      await turnOn();
      await row('delivered', 'delivery', { codes: ['A'] });
      await row('delivered', 'delivery', { codes: ['A'], riderId: rider2.id });
      await row('delivered', 'return_to_seller', { codes: ['A'] });
      expect(await lines()).toHaveLength(3);
    });

    it('a voided credit frees its boxes for a later sibling', async () => {
      await turnOn();
      const first = await row('delivered', 'delivery', { codes: ['A'] });
      await svc.voidLines(admin, { id: (await lines())[0].id, reason: 'Duplicate scan' });
      await row('delivered', 'delivery', { codes: ['A'] });
      expect((await lines()).map((l) => l.status)).toEqual(['voided', 'pending']);
      expect(first.id).toBeTruthy();
    });

    it('the warehouse rate wins over the platform rate, even at zero; null falls back', async () => {
      await turnOn('0.25', '0.5');
      await ds.getRepository(HubOpsSettings).save(ds.getRepository(HubOpsSettings).create({ hubId: hub.id, ratePickupUsd: 0.4, rateDeliveryUsd: 0 }));
      await row('scanned_in', 'pickup', { codes: ['A'] });
      await row('delivered', 'delivery', { codes: ['B'] });
      await row('delivered', 'delivery', { codes: ['C'], hubId: hub2.id });
      await row('scanned_in', 'pickup', { codes: ['D'], hubId: hub2.id });
      expect(await compact()).toEqual(['pickup:1:0.4:pending', 'delivery:1:0.5:pending', 'pickup:1:0.25:pending']);
      expect((await lines()).map((l) => l.hubId)).toEqual([hub.id, hub2.id, hub2.id]);
    });

    it('a rate of zero credits nothing', async () => {
      await turnOn('0', '0');
      await row('delivered', 'delivery', { codes: ['A'] });
      expect(await lines()).toHaveLength(0);
    });

    it('puts the credit in the pay week of the warehouse zone (Monday 00:00 Kinshasa)', async () => {
      await turnOn();
      await ds.getRepository(HubOpsSettings).save(ds.getRepository(HubOpsSettings).create({ hubId: hub.id, timezone: 'Africa/Kinshasa' }));
      await row('delivered', 'delivery', { codes: ['A'], at: new Date('2026-11-29T22:30:00Z') }); // Sunday 23:30 local
      await row('delivered', 'delivery', { codes: ['B'], at: new Date('2026-11-29T23:30:00Z') }); // Monday 00:30 local
      const l = await lines();
      expect(l[0].periodStart.toISOString()).toBe('2026-11-22T23:00:00.000Z');
      expect(l[1].periodStart.toISOString()).toBe('2026-11-29T23:00:00.000Z');
      expect(l[1].periodEnd.toISOString()).toBe('2026-12-06T23:00:00.000Z');
    });

    it('is wired to the ledger: TraceService.record credits through the one hook, and a failing hook never blocks the write', async () => {
      await turnOn();
      const task = { id: 't-x', orderId: 'o-x', orderReference: 'KOM-X', kind: 'delivery' as const, hubId: hub.id, riderId: rider.id };
      const saved = await trace.record({ task, type: 'delivered' });
      expect(saved?.type).toBe('delivered');
      expect(await compact()).toEqual(['delivery:1:0.5:pending']);
      trace.onRecorded(async () => {
        throw new Error('boom');
      });
      const again = await trace.record({ task: { ...task, id: 't-y' }, type: 'delivered' });
      expect(again).not.toBeNull();
      expect(await ds.getRepository(DeliveryTaskEvent).count()).toBe(2);
    });

    it('tells the rider and the finance room live', async () => {
      await turnOn();
      await row('delivered', 'delivery', { codes: ['A'] });
      expect(emitter.toUser).toHaveBeenCalledWith(rider.id, 'earnings:updated', { reason: 'credited' });
      expect(emitter.toRoles).toHaveBeenCalledWith(['admin', 'admin_finance'], 'riderPay:updated', expect.anything());
    });
  });

  describe('voiding a reversed leg', () => {
    it('a voided event voids the pending and approved credits of that leg, with its reason, and a paid one stays', async () => {
      await turnOn();
      const a = await row('delivered', 'express', { codes: ['A'], taskId: 'leg-1' });
      const b = await row('delivered', 'delivery', { codes: ['B'], taskId: 'leg-2' });
      const c = await row('delivered', 'delivery', { codes: ['C'], taskId: 'leg-3' });
      const [d0] = await lines({ taskId: 'leg-3' });
      await svc.approve(admin, { ids: [d0.id] });
      await svc.markPaid(admin, { ids: [d0.id], reference: 'MP-1' });
      await row('voided', 'express', { taskId: 'leg-1', reason: 'Refunded' });
      await row('voided', 'delivery', { taskId: 'leg-3', reason: 'Refunded' });
      const byTask = async (t: string) => (await lines({ taskId: t })).map((l) => [l.status, l.voidReason, l.voidedById]);
      expect(await byTask('leg-1')).toEqual([['voided', 'Refunded', 'system'], ['voided', 'Refunded', 'system']]);
      expect(await byTask('leg-2')).toEqual([['pending', null, null]]);
      expect((await byTask('leg-3'))[0][0]).toBe('paid');
      expect([a.id, b.id, c.id]).toHaveLength(3);
      expect((await ds.getRepository(AuditLog).find({ where: { action: 'rider.earning.voided' } })).length).toBe(1);
    });
  });

  describe('finance', () => {
    const seed = async () => {
      await turnOn('0.25', '0.5');
      await row('scanned_in', 'pickup', { codes: ['A', 'B'], taskId: 'p1', ref: 'KOM-1' });
      await row('delivered', 'delivery', { codes: ['A', 'B', 'C'], taskId: 'd1', ref: 'KOM-2' });
      await row('delivered', 'delivery', { codes: ['D'], taskId: 'd2', ref: 'KOM-3', riderId: rider2.id });
      await row('delivered', 'delivery', { codes: ['E'], taskId: 'd3', ref: 'KOM-4', riderId: rider2.id, hubId: hub2.id });
    };
    const now = new Date('2026-11-26T10:00:00Z');

    it('lists the riders of a period with pickups, deliveries, parcels, amounts and status', async () => {
      await seed();
      const r = await svc.riders(admin, {}, now);
      expect(r.period.key).toBe('2026-11-23');
      expect(r.periods).toContain('2026-11-23');
      expect(r.riders.map((x) => [x.riderName, x.pickups, x.deliveries, x.parcels, x.amountUsd, x.status])).toEqual([
        ['Awa', 2, 3, 5, 2, 'pending'],
        ['Bako', 0, 2, 2, 1, 'pending'],
      ]);
      expect(r.totals).toMatchObject({ parcels: 7, amountUsd: 3, pendingUsd: 3, paidUsd: 0 });
      expect(r.rates).toEqual({ pickupUsd: 0.25, deliveryUsd: 0.5 });
      const empty = await svc.riders(admin, { period: '2026-11-16' }, now);
      expect(empty.riders).toEqual([]);
      const filtered = await svc.riders(admin, { hubId: hub2.id }, now);
      expect(filtered.riders.map((x) => x.riderName)).toEqual(['Bako']);
    });

    it('lists one rider\'s lines, newest first, with a cursor that joins up', async () => {
      await turnOn();
      for (let i = 0; i < 5; i++) await row('delivered', 'delivery', { codes: [`X${i}`], at: new Date(Date.UTC(2026, 10, 24, 8, i)) });
      const p1 = await svc.riderLines(admin, { riderId: rider.id, limit: 2 }, now);
      expect(p1.lines).toHaveLength(2);
      const p2 = await svc.riderLines(admin, { riderId: rider.id, limit: 2, cursor: p1.nextCursor }, now);
      const p3 = await svc.riderLines(admin, { riderId: rider.id, limit: 2, cursor: p2.nextCursor }, now);
      const all = [p1, p2, p3].flatMap((p) => p.lines);
      expect(all.map((l) => l.orderReference)).toHaveLength(5);
      expect(new Set(all.map((l) => l.id)).size).toBe(5);
      expect(all.map((l) => new Date(l.earnedAt).getTime())).toEqual([...all.map((l) => new Date(l.earnedAt).getTime())].sort((a, b) => b - a));
      expect(p3.nextCursor).toBeNull();
    });

    it('approve -> mark paid with a reference -> the rider is told once, with their own total; paid is final', async () => {
      await seed();
      const ids = (await lines()).map((l) => l.id);
      const a = await svc.approve(finance, { ids });
      expect(a).toMatchObject({ updated: 4, parcels: 7 });
      expect((await lines()).every((l) => l.status === 'approved' && l.approvedById === finance.id && l.approvedAt)).toBe(true);
      const p = await svc.markPaid(finance, { ids, reference: 'MP-778' });
      expect(p).toMatchObject({ updated: 4, reference: 'MP-778' });
      expect((await lines()).every((l) => l.status === 'paid' && l.paidRef === 'MP-778' && l.paidById === finance.id && l.paidAt)).toBe(true);
      expect(notices).toHaveLength(2); // one per rider
      const awa = notices.find((n) => n.userId === rider.id)!;
      expect(awa).toMatchObject({ title: 'Incentive paid', body: '$2.00 for 5 parcels was paid. Reference MP-778.', type: 'earnings' });
      expect(notices.find((n) => n.userId === rider2.id)!.body).toBe('$1.00 for 2 parcels was paid. Reference MP-778.');
      await expect(svc.approve(finance, { ids })).rejects.toThrow('There are no pending lines to approve.');
      await expect(svc.markPaid(finance, { ids, reference: 'again' })).rejects.toThrow('Only approved lines can be marked paid. Approve them first.');
      const audit = await ds.getRepository(AuditLog).find({ order: { createdAt: 'ASC' } });
      expect(audit.map((x) => [x.action, x.role, x.entity])).toEqual([['rider.pay.approved', 'admin_finance', 'rider_earning'], ['rider.pay.paid', 'admin_finance', 'rider_earning']]);
      expect(audit[0].detail).toBe('4 line(s) · $3.00');
      expect(audit[1].detail).toBe('4 line(s) · $3.00 · ref MP-778');
    });

    it('a pending line cannot be paid: approval comes first; a reference is required', async () => {
      await seed();
      const ids = (await lines()).map((l) => l.id);
      await expect(svc.markPaid(admin, { ids, reference: 'MP-1' })).rejects.toThrow('Only approved lines can be marked paid. Approve them first.');
      await svc.approve(admin, { ids });
      await expect(svc.markPaid(admin, { ids })).rejects.toThrow(/Payment reference must be/);
      await expect(svc.markPaid(admin, { ids, reference: 'x' })).rejects.toThrow(/Payment reference must be/);
      expect(notices).toHaveLength(0);
    });

    it('acts on a rider and a period without listing the ids', async () => {
      await seed();
      const r = await svc.approve(admin, { period: '2026-11-23', riderId: rider2.id });
      expect(r.updated).toBe(2);
      expect((await lines({ riderId: rider.id })).every((l) => l.status === 'pending')).toBe(true);
      await svc.approve(admin, { period: '2026-11-23' });
      expect((await lines()).every((l) => l.status === 'approved')).toBe(true);
      await expect(svc.approve(admin, {})).rejects.toThrow('Choose the lines or a period.');
      await expect(svc.approve(admin, { ids: [] })).rejects.toThrow('Choose at least one line.');
    });

    it('voids a line with a reason at any step (never editing the amount), keeps who and when, and refuses a short reason', async () => {
      await seed();
      const [first] = await lines();
      await svc.approve(admin, { ids: [first.id] });
      await expect(svc.voidLines(admin, { id: first.id, reason: 'x' })).rejects.toThrow(/Reason must be/);
      const r = await svc.voidLines(finance, { id: first.id, reason: 'Parcel was never handed over' });
      expect(r.updated).toBe(1);
      const after = (await lines({ id: first.id }))[0];
      expect(after).toMatchObject({ status: 'voided', voidReason: 'Parcel was never handed over', voidedById: finance.id, amountUsd: first.amountUsd, rateUsd: first.rateUsd, parcels: first.parcels });
      await expect(svc.voidLines(finance, { id: first.id, reason: 'again please' })).rejects.toThrow('Those lines cannot be voided.');
      const list = await svc.riders(admin, {}, now);
      expect(list.riders.find((x) => x.riderName === 'Awa')!.parcels).toBe(3); // a voided line leaves the totals
      const [log] = await ds.getRepository(AuditLog).find({ where: { action: 'rider.earning.voided' } });
      expect(log.detail).toBe(`${first.orderReference} · Parcel was never handed over`);
    });

    it('a paid line can still be voided (a clawback), and the rider is not told twice', async () => {
      await seed();
      const ids = (await lines()).map((l) => l.id);
      await svc.approve(admin, { ids });
      await svc.markPaid(admin, { ids, reference: 'R1' });
      await svc.voidLines(admin, { id: ids[0], reason: 'Paid by mistake' });
      expect((await lines({ id: ids[0] }))[0]).toMatchObject({ status: 'voided', paidRef: 'R1' });
      expect(notices).toHaveLength(2);
    });

    it('only finance admins approve, pay or void; a warehouse manager reads their own warehouse and nothing else', async () => {
      await seed();
      const ids = (await lines()).map((l) => l.id);
      const m = manager(hub);
      for (const who of [m, { ...admin, role: 'admin_operations' }, { ...admin, role: 'admin_support' }, { id: 'x', role: 'rider', name: 'R' }, { id: 'c', role: 'customer', name: 'C' }]) {
        await expect(svc.approve(who, { ids })).rejects.toThrow('Only finance admins can approve, pay or void rider pay.');
        await expect(svc.markPaid(who, { ids, reference: 'MP-1' })).rejects.toThrow('Only finance admins can approve, pay or void rider pay.');
        await expect(svc.voidLines(who, { id: ids[0], reason: 'nope nope' })).rejects.toThrow('Only finance admins can approve, pay or void rider pay.');
      }
      expect((await lines()).every((l) => l.status === 'pending')).toBe(true);
      const mine = await svc.riders(m, { hubId: hub2.id }, now); // the hub they ask for is ignored: it is always their own
      expect(mine.riders.map((x) => x.riderName)).toEqual(['Awa', 'Bako']);
      expect(mine.totals.parcels).toBe(6);
      expect(mine.canManage).toBe(false);
      const other = await svc.riders(manager(hub2), {}, now);
      expect(other.riders.map((x) => x.riderName)).toEqual(['Bako']);
      expect(other.totals.parcels).toBe(1);
      const csv = await svc.exportCsv(m, { hubId: hub2.id }, 'en', now);
      expect(csv.rows).toBe(3);
      await expect(svc.riders({ id: 's', role: 'warehouse_staff', name: 'Op', hubId: hub.id, tier: 'supervisor' }, {}, now)).rejects.toThrow('Only finance admins and warehouse managers can see rider pay.');
      await expect(svc.riders({ id: 's', role: 'warehouse_staff', name: 'Op', hubId: null, tier: 'manager' }, {}, now)).rejects.toThrow('Only finance admins and warehouse managers can see rider pay.');
      await expect(svc.riders({ ...admin, role: 'admin_operations' }, {}, now)).rejects.toThrow('Only finance admins and warehouse managers can see rider pay.');
      await expect(svc.exportCsv({ id: 'c', role: 'customer', name: 'C' }, {}, 'en', now)).rejects.toThrow('Only finance admins and warehouse managers can see rider pay.');
    });

    it('exports the period as a CSV in the language asked (BOM, CRLF, one row per line)', async () => {
      await seed();
      const en = await svc.exportCsv(admin, { period: '2026-11-23' }, 'en', now);
      expect(en.filename).toBe('rider-pay-2026-11-23.csv');
      expect(en.csv.startsWith('﻿Period start (UTC),Rider,Warehouse,Order,Leg,For,Parcels')).toBe(true);
      const rows = en.csv.trim().split('\r\n');
      expect(rows).toHaveLength(5);
      expect(rows.some((r) => r.includes('Awa') && r.includes('KOM-2') && r.includes('Delivery') && r.includes('1.50') && r.includes('Pending'))).toBe(true);
      const fr = await svc.exportCsv(admin, { period: '2026-11-23', riderId: rider2.id, status: 'pending' }, 'fr', now);
      expect(fr.csv).toContain('Début de période (UTC),Livreur,Entrepôt,Commande,Étape,Pour,Colis');
      expect(fr.csv).toContain('En attente');
      expect(fr.rows).toBe(2);
      expect(fr.truncated).toBe(false);
    });

    it('the pay screen refuses a pay period that is not a date', async () => {
      await expect(svc.riders(admin, { period: 'last week' }, now)).rejects.toThrow('Choose a valid pay period.');
    });
  });

  describe("the rider's own view", () => {
    const now = new Date('2026-11-26T10:00:00Z');
    it('shows today, this week and the period, pending vs paid, and only their own lines', async () => {
      await turnOn('0.25', '0.5');
      await row('delivered', 'delivery', { codes: ['A', 'B'], at: new Date('2026-11-26T08:00:00Z') });
      await row('scanned_in', 'pickup', { codes: ['C'], at: new Date('2026-11-24T08:00:00Z') });
      await row('delivered', 'delivery', { codes: ['Z'], riderId: rider2.id, at: new Date('2026-11-26T09:00:00Z') });
      await row('delivered', 'delivery', { codes: ['OLD'], at: new Date('2026-11-10T09:00:00Z') });
      const awaLines = await lines({ riderId: rider.id });
      const toPay = awaLines.filter((l) => l.parcels === 2 || l.basis === 'pickup').map((l) => l.id);
      await svc.approve(admin, { ids: toPay });
      await svc.markPaid(admin, { ids: [toPay[0]], reference: 'MP-9' });
      const v = await svc.forRider(rider.id, {}, now);
      expect(v.enabled).toBe(true);
      expect(v.today).toMatchObject({ deliveries: 2, pickups: 0, parcels: 2, amountUsd: 1 });
      expect(v.week).toMatchObject({ deliveries: 2, pickups: 1, parcels: 3, amountUsd: 1.25 });
      expect(v.periodTotals.parcels).toBe(3);
      expect(v.week.paidUsd + v.week.approvedUsd + v.week.pendingUsd).toBeCloseTo(1.25, 5);
      expect(v.week.paidUsd).toBeGreaterThan(0);
      expect(v.lines.map((l) => l.riderId)).toEqual([rider.id, rider.id]);
      expect(v.lines[0]).toEqual(expect.objectContaining({ orderReference: expect.any(String), status: expect.any(String), amountUsd: expect.any(Number) }));
      const before = await svc.forRider(rider.id, { period: '2026-11-09' }, now);
      expect(before.lines).toHaveLength(1);
      expect(before.periodTotals.parcels).toBe(1);
      expect(before.today.parcels).toBe(2); // today does not move with the period picked
    });

    it('is empty and says when incentives are off, and never shows another rider\'s money', async () => {
      const off = await svc.forRider(rider.id, {}, now);
      expect(off).toMatchObject({ enabled: false, lines: [], nextCursor: null });
      expect(off.today.amountUsd).toBe(0);
    });
  });

  describe('configuration', () => {
    it('reads the switch and the rates, treating bad stored values as zero', async () => {
      expect(await svc.config()).toEqual({ enabled: false, pickupUsd: 0, deliveryUsd: 0, period: 'weekly' });
      await turnOn('0.3', 'garbage');
      expect(await svc.config()).toEqual({ enabled: true, pickupUsd: 0.3, deliveryUsd: 0, period: 'weekly' });
    });

    it('lists the warehouses with their own rates for finance, and a manager only their own', async () => {
      await turnOn('0.25', '0.5');
      await ds.getRepository(HubOpsSettings).save(ds.getRepository(HubOpsSettings).create({ hubId: hub2.id, ratePickupUsd: 0.4, rateDeliveryUsd: null }));
      const all = await svc.hubRates(finance);
      expect(all.platform).toEqual({ pickupUsd: 0.25, deliveryUsd: 0.5 });
      expect(all.hubs.map((h) => [h.name, h.ratePickupUsd, h.rateDeliveryUsd])).toEqual([['Entrepôt Kinshasa', null, null], ['Entrepôt Limete', 0.4, null]]);
      expect((await svc.hubRates(manager(hub2))).hubs.map((h) => h.name)).toEqual(['Entrepôt Limete']);
      expect((await svc.hubRates(manager(hub2))).canManage).toBe(false);
    });
  });

  it('a notice that cannot be sent does not undo the payment', async () => {
    await turnOn();
    await row('delivered', 'delivery', { codes: ['A'] });
    notifications.toUser.mockRejectedValueOnce(new Error('push down'));
    const ids = (await lines()).map((l) => l.id);
    await svc.approve(admin, { ids });
    await svc.markPaid(admin, { ids, reference: 'MP-5' });
    expect((await lines())[0].status).toBe('paid');
    expect(await ds.getRepository(Notification).count()).toBe(0);
  });
});
