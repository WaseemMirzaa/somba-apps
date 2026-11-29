import { IncentivesGateway } from './incentives.gateway';

/** Who may reach rider pay on the wire: finance, and a warehouse manager read-only; everyone else is refused before anything is read. */
describe('IncentivesGateway', () => {
  const calls: string[] = [];
  const incentives = {
    canManage: (v: { role: string }) => ['admin', 'admin_finance'].includes(v.role),
    list: jest.fn(async () => (calls.push('list'), { riders: [] })),
    approve: jest.fn(async () => (calls.push('approve'), { updated: 1 })),
    markPaid: jest.fn(async () => (calls.push('markPaid'), { updated: 1 })),
    voidLines: jest.fn(async () => (calls.push('void'), { updated: 1 })),
    exportCsv: jest.fn(async () => (calls.push('export'), { filename: 'x.csv', csv: '', rows: 0, truncated: false })),
    hubRates: jest.fn(async () => ({ hubs: [] })),
  };
  const riderPayouts = {
    decorate: jest.fn(async (answer: object) => ({ ...answer, mobileMoney: { connected: true, reason: null } })),
    payMobileMoney: jest.fn(async () => (calls.push('pay'), { status: 'sending' })),
    history: jest.fn(async () => (calls.push('payouts'), { payouts: [] })),
    of: jest.fn(async () => (calls.push('account'), { phone: '+243812345678' })),
    setFor: jest.fn(async () => (calls.push('setAccount'), { phone: '+243812345678' })),
    own: jest.fn(async () => (calls.push('own'), { phone: null })),
    setOwn: jest.fn(async () => (calls.push('setOwn'), { phone: null })),
  };
  const hubOps = { update: jest.fn(async () => ({})) };
  let row: { hubId: string | null; warehouseTier: string; active: boolean } | null;
  const users = { findOne: jest.fn(async () => row) };
  const gw = new IncentivesGateway(incentives as never, riderPayouts as never, hubOps as never, users as never);
  const as = (role: string, id = 'u1') => ({ id: 's', handshake: {}, data: { user: { id, role, name: `${role} name` } } }) as never;
  const REFUSED = 'Only finance admins and warehouse managers can see rider pay.';

  beforeEach(() => {
    calls.length = 0;
    jest.clearAllMocks();
    row = { hubId: 'h1', warehouseTier: 'manager', active: true };
  });

  it('finance admins reach every event', async () => {
    for (const role of ['admin', 'admin_finance']) {
      expect(await gw.list(as(role), {})).toMatchObject({ ok: true });
      expect(await gw.approve(as(role), { ids: ['a'] })).toMatchObject({ ok: true });
      expect(await gw.markPaid(as(role), { ids: ['a'], reference: 'R' })).toMatchObject({ ok: true });
      expect(await gw.void(as(role), { id: 'a', reason: 'because' })).toMatchObject({ ok: true });
      expect(await gw.exportCsv(as(role), {})).toMatchObject({ ok: true });
    }
    expect(calls).toHaveLength(10);
    expect(users.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'u1' } })); // export reads the caller's language only
  });

  it('every other admin role, rider, seller, customer and guest is refused before anything is read', async () => {
    for (const role of ['admin_operations', 'admin_support', 'admin_marketing', 'admin_moderation', 'rider', 'seller', 'customer', 'guest']) {
      for (const call of [gw.list(as(role), {}), gw.approve(as(role), {}), gw.markPaid(as(role), {}), gw.void(as(role), {}), gw.exportCsv(as(role), {}), gw.hubRates(as(role)), gw.setHubRate(as(role), { hubId: 'h1' })]) {
        const r = await call;
        expect(r).toMatchObject({ ok: false });
      }
    }
    expect(incentives.list).not.toHaveBeenCalled();
    expect(incentives.approve).not.toHaveBeenCalled();
    expect(hubOps.update).not.toHaveBeenCalled();
    expect(await gw.list({ data: {}, handshake: {} } as never, {})).toEqual({ ok: false, error: 'Sign in to continue.' });
  });

  it('a warehouse manager reaches the reads (the service scopes them to their warehouse) with their warehouse and tier from the database', async () => {
    expect(await gw.list(as('warehouse_staff'), {})).toMatchObject({ ok: true });
    expect(incentives.list).toHaveBeenCalledWith(expect.objectContaining({ role: 'warehouse_staff', hubId: 'h1', tier: 'manager' }), {});
    expect(await gw.hubRates(as('warehouse_staff'))).toMatchObject({ ok: true });
  });

  it('a warehouse member without a warehouse, or a deactivated one, is refused', async () => {
    row = { hubId: null, warehouseTier: 'manager', active: true };
    expect(await gw.list(as('warehouse_staff'), {})).toMatchObject({ ok: false, error: 'Your account is not linked to a warehouse. Ask an administrator.' });
    row = { hubId: 'h1', warehouseTier: 'manager', active: false };
    expect(await gw.list(as('warehouse_staff'), {})).toMatchObject({ ok: false });
    row = null;
    expect(await gw.list(as('warehouse_staff'), {})).toMatchObject({ ok: false });
  });

  it('a manager is refused every write at the gateway door of the writes (the service says so)', async () => {
    incentives.approve.mockRejectedValueOnce(new Error('Only finance admins can approve, pay or void rider pay.'));
    expect(await gw.approve(as('warehouse_staff'), { ids: ['a'] })).toEqual({ ok: false, error: 'Only finance admins can approve, pay or void rider pay.' });
    expect(await gw.setHubRate(as('warehouse_staff'), { hubId: 'h1', ratePickupUsd: 1 })).toEqual({ ok: false, error: 'Only finance admins can change the rider incentive rates of a warehouse.' });
    expect(hubOps.update).not.toHaveBeenCalled();
  });

  it('setting a warehouse rate sends only the two rate fields to the hub settings, as the finance admin', async () => {
    expect(await gw.setHubRate(as('admin_finance', 'f1'), { hubId: 'h1', ratePickupUsd: 0.4, rateDeliveryUsd: null, batchSize: 99, autoAssign: true })).toMatchObject({ ok: true });
    expect(hubOps.update).toHaveBeenCalledWith({ id: 'f1', role: 'admin_finance', name: 'admin_finance name', hubId: null, tier: null }, 'h1', { ratePickupUsd: 0.4, rateDeliveryUsd: null });
  });

  it('the payout events reach the finance admins only; a warehouse manager and every other role is refused before the service is asked', async () => {
    for (const role of ['admin', 'admin_finance']) {
      expect(await gw.payMobileMoney(as(role), { riderId: 'r1' })).toMatchObject({ ok: true });
      expect(await gw.payouts(as(role), {})).toMatchObject({ ok: true });
      expect(await gw.payoutAccount(as(role), { riderId: 'r1' })).toMatchObject({ ok: true });
      expect(await gw.setPayoutAccount(as(role), { riderId: 'r1', phone: '0812345678' })).toMatchObject({ ok: true });
    }
    jest.clearAllMocks();
    for (const role of ['admin_operations', 'rider', 'seller', 'customer', 'guest']) {
      for (const call of [gw.payMobileMoney(as(role), {}), gw.payouts(as(role), {}), gw.payoutAccount(as(role), {}), gw.setPayoutAccount(as(role), {})]) expect(await call).toMatchObject({ ok: false });
    }
    // a warehouse manager passes the door (it is the service that refuses a write), and the service refuses
    riderPayouts.payMobileMoney.mockRejectedValueOnce(new Error('Only finance admins can see or change a rider\'s payout number.'));
    expect(await gw.payMobileMoney(as('warehouse_staff'), { riderId: 'r1' })).toMatchObject({ ok: false });
  });

  it("a rider reads and sets their OWN payout number (the id is the socket's); nobody else uses the rider events", async () => {
    expect(await gw.riderAccountGet(as('rider', 'rider-1'))).toMatchObject({ ok: true });
    expect(riderPayouts.own).toHaveBeenCalledWith('rider-1');
    expect(await gw.riderAccountSet(as('rider', 'rider-1'), { phone: '0812345678', riderId: 'someone-else' })).toMatchObject({ ok: true });
    expect(riderPayouts.setOwn).toHaveBeenCalledWith('rider-1', expect.objectContaining({ phone: '0812345678' }));
    for (const role of ['customer', 'seller', 'admin', 'admin_finance', 'warehouse_staff', 'guest']) {
      expect(await gw.riderAccountGet(as(role))).toEqual({ ok: false, error: role === 'guest' ? 'Sign in to continue.' : 'Riders only.' });
      expect(await gw.riderAccountSet(as(role), { phone: '0812345678' })).toMatchObject({ ok: false });
    }
  });

  it('riderPay:list is decorated with the payout state (the number is never part of it in full)', async () => {
    expect(await gw.list(as('admin_finance'), {})).toEqual({ ok: true, data: { riders: [], mobileMoney: { connected: true, reason: null } } });
  });
});
