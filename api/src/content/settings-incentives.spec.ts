import { PUBLIC_SETTINGS, RIDER_INCENTIVE_PRIVATE, SettingsService } from './settings.service';

/**
 * The rider incentive settings: only the switch is public (the rider app shows its Earnings card from it, live); the rates and the
 * period are admin-written and reach staff views only; every value is validated.
 */
describe('rider incentive settings', () => {
  const rows: Record<string, string> = {};
  const toRoles: { roles: string[]; event: string; payload: Record<string, string> }[] = [];
  const repo = {
    find: async () => Object.entries(rows).map(([key, value]) => ({ key, value })),
    findOne: async ({ where }: { where: { key: string } }) => (rows[where.key] !== undefined ? { key: where.key, value: rows[where.key] } : null),
    create: (r: { key: string; value: string }) => r,
    save: async (r: { key: string; value: string }) => ((rows[r.key] = r.value), r),
  };
  const svc = new SettingsService(repo as never, { toRoles: (roles: string[], event: string, payload: Record<string, string>) => void toRoles.push({ roles, event, payload }) } as never);
  const to = (role: string) => toRoles.filter((e) => e.roles.includes(role)).pop()?.payload ?? {};
  beforeEach(() => {
    Object.keys(rows).forEach((k) => delete rows[k]);
    toRoles.length = 0;
  });

  it('a server that never stored it says: incentives off', async () => {
    expect(await svc.clientView()).toMatchObject({ riderIncentivesEnabled: 'false' });
  });

  it('only the switch is public; the rates and the period are not', async () => {
    expect(PUBLIC_SETTINGS).toContain('riderIncentivesEnabled');
    for (const k of RIDER_INCENTIVE_PRIVATE) expect(PUBLIC_SETTINGS as readonly string[]).not.toContain(k);
    await svc.set('riderIncentivesEnabled', 'true');
    await svc.set('riderRatePickupUsd', '0.25');
    await svc.set('riderRateDeliveryUsd', '0.5');
    await svc.set('riderIncentivePeriod', 'weekly');
    const pub = await svc.publicView();
    expect(pub).toMatchObject({ riderIncentivesEnabled: 'true' });
    expect(Object.keys(pub)).not.toEqual(expect.arrayContaining(['riderRatePickupUsd']));
    expect(await svc.clientView()).not.toHaveProperty('riderRateDeliveryUsd');
    expect(await svc.clientView()).not.toHaveProperty('riderIncentivePeriod');
  });

  it('riders hear the switch live and never the rates; staff and finance get the rates; the super admin everything', async () => {
    await svc.set('riderRatePickupUsd', '0.25');
    await svc.set('riderIncentivesEnabled', 'true');
    for (const role of ['rider', 'customer', 'seller', 'guest']) {
      expect(to(role)).toMatchObject({ riderIncentivesEnabled: 'true' });
      expect(to(role)).not.toHaveProperty('riderRatePickupUsd');
    }
    for (const role of ['warehouse_staff', 'admin_finance']) expect(to(role)).toMatchObject({ riderIncentivesEnabled: 'true', riderRatePickupUsd: '0.25' });
    expect(to('admin')).toMatchObject({ riderIncentivesEnabled: 'true', riderRatePickupUsd: '0.25' });
    expect(await svc.staffView()).toMatchObject({ riderRatePickupUsd: '0.25' });
  });

  it('validates every value', async () => {
    await expect(svc.set('riderIncentivesEnabled', 'maybe')).rejects.toThrow('Rider incentives switch');
    await expect(svc.set('riderRatePickupUsd', '-1')).rejects.toThrow('Pickup rate must be');
    await expect(svc.set('riderRatePickupUsd', '101')).rejects.toThrow('Pickup rate must be');
    await expect(svc.set('riderRateDeliveryUsd', 'abc')).rejects.toThrow('Delivery rate must be');
    await expect(svc.set('riderRateDeliveryUsd', '0.255')).rejects.toThrow('Delivery rate must have at most two decimals.');
    await expect(svc.set('riderIncentivePeriod', 'daily')).rejects.toThrow('Pay period');
    expect(rows).toEqual({});
    await svc.set('riderRateDeliveryUsd', '0');
    await svc.set('riderRatePickupUsd', '100');
    expect(rows).toEqual({ riderRateDeliveryUsd: '0', riderRatePickupUsd: '100' });
  });
});
