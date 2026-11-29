import { DataSource } from 'typeorm';
import { DeliveryTask, DeliveryTaskEvent, Parcel, ParcelGroupOrder, User } from '../database/entities';
import { testDb } from '../testing/test-db';
import { PositionService } from './position.service';
import { TraceGateway } from './trace.gateway';
import { TraceService } from './trace.service';

/** Who may call the trace events: riders their own, the desk admins and warehouse staff within their scope, nobody else. */
describe('TraceGateway', () => {
  let ds: DataSource;
  let gw: TraceGateway;
  let shift: 'on' | 'off' | 'break';
  const users: Record<string, User> = {};
  const as = (u: User | null, role = u?.role ?? 'guest') => ({ data: { user: u ? { id: u.id, role, name: u.name } : { id: 'g', role: 'guest', name: '' } } }) as never;
  const mk = async (key: string, role: User['role'], extra: Partial<User> = {}) => {
    users[key] = await ds.getRepository(User).save(ds.getRepository(User).create({ emailHash: key, email: `${key}@t.test`, passwordHash: 'x', name: key, role, ...extra }));
  };
  const day = (ms: number) => new Date(Date.now() + ms).toISOString().slice(0, 10);

  beforeEach(async () => {
    ds = await testDb();
    shift = 'on';
    const trace = new TraceService(ds.getRepository(DeliveryTaskEvent), ds.getRepository(DeliveryTask), ds.getRepository(User), ds.getRepository(Parcel), ds.getRepository(ParcelGroupOrder));
    gw = new TraceGateway(trace, new PositionService(ds.getRepository(User), { statusOf: async () => shift } as never), ds.getRepository(User));
    await mk('rider', 'rider', { hubId: 'h1' });
    await mk('boss', 'admin');
    await mk('support', 'admin_support' as never);
    await mk('sup', 'warehouse_staff', { hubId: 'h1', warehouseTier: 'supervisor' });
    await mk('op', 'warehouse_staff', { hubId: 'h1', warehouseTier: 'operator' });
    await mk('nohub', 'warehouse_staff', { hubId: null, warehouseTier: 'manager' });
    await mk('customer', 'customer');
  });
  afterEach(async () => ds.destroy());

  it('rider:position is for riders only, works with no task, and says why a report was not kept instead of failing', async () => {
    expect(await gw.position(as(users.rider), { lat: -4.3, lng: 15.3 })).toEqual({ ok: true, data: { recorded: true } });
    expect((await ds.getRepository(User).findOneByOrFail({ id: users.rider.id })).lastLat).toBe(-4.3);
    expect(await gw.position(as(users.rider), { lat: -4.3, lng: 15.3 })).toEqual({ ok: true, data: { recorded: false, reason: 'throttled' } });
    expect(await gw.position(as(users.rider), { lat: 200, lng: 15.3 })).toEqual({ ok: true, data: { recorded: false, reason: 'invalid' } });
    await ds.getRepository(User).update({ id: users.rider.id }, { lastPositionAt: null, lastLat: null, lastLng: null });
    shift = 'off';
    expect(await gw.position(as(users.rider), { lat: -4.3, lng: 15.3 })).toEqual({ ok: true, data: { recorded: false, reason: 'off_shift' } });
    for (const who of [users.boss, users.sup, users.customer]) expect(await gw.position(as(who), { lat: 1, lng: 1 })).toEqual({ ok: false, error: 'Riders only.' });
    expect(await gw.position(as(null), { lat: 1, lng: 1 })).toEqual({ ok: false, error: 'Riders only.' });
  });

  it('rider:history is the rider\'s own and nobody else\'s', async () => {
    expect(await gw.history(as(users.rider), {})).toEqual({ ok: true, data: { items: [], nextCursor: null } });
    expect(await gw.history(as(users.boss), {})).toEqual({ ok: false, error: 'Riders only.' });
  });

  it('trace:list and trace:export: the desk admins and the warehouse staff of a warehouse; no other admin, seller, customer, guest or unlinked account', async () => {
    const q = { riderId: users.rider.id, from: day(-86_400_000), to: day(86_400_000) };
    expect(await gw.list(as(users.boss), q)).toEqual({ ok: true, data: { items: [], nextCursor: null } });
    expect(await gw.list(as(users.sup), q)).toMatchObject({ ok: true });
    expect(await gw.list(as(users.op), q)).toEqual({ ok: false, error: "Only supervisors and managers can see a rider's history." });
    expect(await gw.list(as(users.support), q)).toEqual({ ok: false, error: 'Only operations admins and warehouse staff can work the warehouse desk.' });
    expect(await gw.list(as(users.nohub), q)).toEqual({ ok: false, error: 'Your account is not linked to a warehouse. Ask an administrator.' });
    expect(await gw.list(as(users.customer), q)).toEqual({ ok: false, error: 'Staff only.' });
    expect(await gw.list(as(null), q)).toEqual({ ok: false, error: 'Sign in to continue.' });
    expect(await gw.list(as(users.boss), {})).toEqual({ ok: false, error: 'Choose a task, an order or a rider.' });
    const csv = await gw.exportCsv(as(users.sup), { ...q, locale: 'fr' });
    expect(csv).toMatchObject({ ok: true, data: { rows: 0, truncated: false } });
    expect((csv as { data: { csv: string } }).data.csv).toContain('Livreur');
    expect(await gw.exportCsv(as(users.op), q)).toMatchObject({ ok: false });
  });
});
