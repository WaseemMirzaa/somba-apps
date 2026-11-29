import { DataSource } from 'typeorm';
import { AuditLog, ENTITIES, Hub, HubOpsSettings } from '../database/entities';
import { recordingEmitter } from '../testing/test-db';
import { DEFAULT_HUB_OPS, mergeHubOps } from './hub-ops-rules';
import { HubOpsSettingsService } from './hub-ops-settings.service';
import type { Actor } from './logistics.service';

/** The per-warehouse rider incentive rates (R6 / T2): validation, null = the platform rate, and who may change them. */
describe('warehouse incentive rates', () => {
  let ds: DataSource;
  let settings: HubOpsSettingsService;
  let hub: Hub;
  const actor = (role: string, over: Partial<Actor> = {}): Actor => ({ id: `u-${role}`, role, name: role, hubId: null, tier: null, ...over });
  const manager = () => actor('warehouse_staff', { hubId: hub.id, tier: 'manager' });

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: ENTITIES, synchronize: true });
    await ds.initialize();
    hub = await ds.getRepository(Hub).save(ds.getRepository(Hub).create({ name: 'Entrepôt Gombe', city: 'Kinshasa', country: 'CD', lat: -4.3, lng: 15.3 }));
    settings = new HubOpsSettingsService(ds.getRepository(HubOpsSettings), ds.getRepository(Hub), ds.getRepository(AuditLog), recordingEmitter() as never);
  });
  afterEach(async () => ds.destroy());

  describe('rules', () => {
    it('start as null (the platform rate)', () => {
      expect(DEFAULT_HUB_OPS).toMatchObject({ ratePickupUsd: null, rateDeliveryUsd: null });
    });

    it('validates a rate: 0 to 100, two decimals; null or an empty box clears it', () => {
      expect(mergeHubOps(DEFAULT_HUB_OPS, { ratePickupUsd: 0.4, rateDeliveryUsd: '0.55' })).toMatchObject({ ratePickupUsd: 0.4, rateDeliveryUsd: 0.55 });
      const set = mergeHubOps(DEFAULT_HUB_OPS, { ratePickupUsd: 1 });
      expect(mergeHubOps(set, { ratePickupUsd: null }).ratePickupUsd).toBeNull();
      expect(mergeHubOps(set, { ratePickupUsd: '' }).ratePickupUsd).toBeNull();
      expect(mergeHubOps(set, { rateDeliveryUsd: 2 }).ratePickupUsd).toBe(1); // untouched
      expect(mergeHubOps(DEFAULT_HUB_OPS, { ratePickupUsd: 0 }).ratePickupUsd).toBe(0); // a real zero is not "no override"
      expect(() => mergeHubOps(DEFAULT_HUB_OPS, { ratePickupUsd: -1 })).toThrow('Pickup rate must be');
      expect(() => mergeHubOps(DEFAULT_HUB_OPS, { rateDeliveryUsd: 100.5 })).toThrow('Delivery rate must be');
      expect(() => mergeHubOps(DEFAULT_HUB_OPS, { rateDeliveryUsd: 0.123 })).toThrow('Delivery rate must have at most two decimals.');
      expect(() => mergeHubOps(DEFAULT_HUB_OPS, { ratePickupUsd: 'x' })).toThrow('Pickup rate must be');
    });
  });

  describe('who may change them', () => {
    it('a super admin and a finance admin set and clear them; the change is stored, audited and read back', async () => {
      const a = await settings.update(actor('admin'), hub.id, { ratePickupUsd: 0.4 });
      expect(a).toMatchObject({ ratePickupUsd: 0.4, rateDeliveryUsd: null });
      await settings.update(actor('admin_finance'), hub.id, { rateDeliveryUsd: 0.6 });
      expect(await settings.ops(hub.id)).toMatchObject({ ratePickupUsd: 0.4, rateDeliveryUsd: 0.6 });
      await settings.update(actor('admin_finance'), hub.id, { ratePickupUsd: null });
      expect(await settings.ops(hub.id)).toMatchObject({ ratePickupUsd: null, rateDeliveryUsd: 0.6 });
      const logs = await ds.getRepository(AuditLog).find({ where: { action: 'hub.settings.updated' }, order: { createdAt: 'ASC' } });
      expect(logs.map((l) => l.role)).toEqual(['admin', 'admin_finance', 'admin_finance']);
      expect(logs[0].detail).toContain('ratePickupUsd null -> 0.4');
    });

    it('a manager and an operations admin see the rates but cannot change them; the rest of their settings still work', async () => {
      await settings.update(actor('admin'), hub.id, { ratePickupUsd: 0.4 });
      for (const who of [manager(), actor('admin_operations')]) {
        await expect(settings.update(who, hub.id, { ratePickupUsd: 9 })).rejects.toThrow('Only finance admins can change the rider incentive rates of a warehouse.');
        await expect(settings.update(who, hub.id, { rateDeliveryUsd: 1 })).rejects.toThrow('Only finance admins can change the rider incentive rates of a warehouse.');
        await expect(settings.update(who, hub.id, { ratePickupUsd: null, batchSize: 30 })).rejects.toThrow('Only finance admins');
      }
      expect((await settings.ops(hub.id)).batchSize).toBe(20);
      expect((await settings.view(hub.id)).ratePickupUsd).toBe(0.4); // readable
      // A form that sends the unchanged rates back along with its own fields is not a change to them.
      const out = await settings.update(manager(), hub.id, { batchSize: 30, ratePickupUsd: 0.4, rateDeliveryUsd: null });
      expect(out).toMatchObject({ batchSize: 30, ratePickupUsd: 0.4, rateDeliveryUsd: null });
    });

    it('a finance admin changes nothing but the rates', async () => {
      await expect(settings.update(actor('admin_finance'), hub.id, { batchSize: 30 })).rejects.toThrow('Only the warehouse manager or an operations admin can change these settings.');
      await expect(settings.update(actor('admin_finance'), hub.id, { batchSize: 30, ratePickupUsd: 1 })).rejects.toThrow('Only the warehouse manager or an operations admin');
      expect(await ds.getRepository(HubOpsSettings).count()).toBe(0);
    });

    it('nobody else changes anything', async () => {
      for (const role of ['admin_support', 'rider', 'customer', 'seller']) await expect(settings.update(actor(role), hub.id, { ratePickupUsd: 1 })).rejects.toThrow(/Only the warehouse manager/);
    });
  });
});
