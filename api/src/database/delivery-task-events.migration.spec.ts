import { DataSource } from 'typeorm';
import { DeliveryTaskEvents1793610000001 } from './migrations/1793610000001-DeliveryTaskEvents';

describe('DeliveryTaskEvents migration (SQLite)', () => {
  let ds: DataSource;
  const T = (id: string, o: Record<string, string | null>) => {
    const row = { orderId: `o-${id}`, orderReference: `KOM-${id}`, kind: 'delivery', status: 'unassigned', riderId: null, hubId: 'h1', failureReason: null, createdAt: '2026-11-01 08:00:00', updatedAt: '2026-11-01 08:00:00', pickedUpAt: null, receivedAt: null, deliveredAt: null, ...o };
    return ds.query(
      `INSERT INTO delivery_tasks (id, orderId, orderReference, kind, status, riderId, hubId, failureReason, createdAt, updatedAt, pickedUpAt, receivedAt, deliveredAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, row.orderId, row.orderReference, row.kind, row.status, row.riderId, row.hubId, row.failureReason, row.createdAt, row.updatedAt, row.pickedUpAt, row.receivedAt, row.deliveredAt],
    );
  };
  const events = (taskId: string) => ds.query(`SELECT type, riderId, hubId, parcelCount, reason, meta, at, actorId, lat FROM delivery_task_events WHERE taskId = ? ORDER BY at, type`, [taskId]) as Promise<{ type: string; riderId: string | null; hubId: string | null; parcelCount: number; reason: string | null; meta: string; at: string; actorId: string | null; lat: number | null }[]>;
  const run = async (dir: 'up' | 'down') => {
    const q = ds.createQueryRunner();
    try {
      await new DeliveryTaskEvents1793610000001()[dir](q);
    } finally {
      await q.release();
    }
  };

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: false });
    await ds.initialize();
    await ds.query(`CREATE TABLE "users" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar)`);
    await ds.query(
      `CREATE TABLE "delivery_tasks" ("id" varchar PRIMARY KEY NOT NULL, "orderId" varchar NOT NULL, "orderReference" varchar NOT NULL, "kind" varchar NOT NULL, "status" varchar NOT NULL, "riderId" varchar, "hubId" varchar, "failureReason" varchar, "createdAt" datetime NOT NULL, "updatedAt" datetime NOT NULL, "pickedUpAt" datetime, "receivedAt" datetime, "deliveredAt" datetime)`,
    );
    await ds.query(`CREATE TABLE "parcel_scans" ("id" varchar PRIMARY KEY NOT NULL, "parcelId" varchar NOT NULL, "taskId" varchar NOT NULL, "stage" varchar NOT NULL)`);
    await T('delivered', { status: 'delivered', riderId: 'r1', pickedUpAt: '2026-11-02 09:00:00', deliveredAt: '2026-11-02 11:30:00', updatedAt: '2026-11-02 11:30:00' });
    await T('hubbound', { kind: 'pickup', status: 'delivered', riderId: 'r2', pickedUpAt: '2026-11-02 09:00:00', receivedAt: '2026-11-02 10:00:00', deliveredAt: '2026-11-02 10:00:00' });
    await T('waiting', { status: 'assigned', riderId: 'r1', updatedAt: '2026-11-03 07:00:00' });
    await T('failed', { status: 'failed', riderId: 'r1', failureReason: 'Customer not reachable', updatedAt: '2026-11-03 12:00:00' });
    await T('cancelled', { status: 'failed', failureReason: 'Order cancelled', updatedAt: '2026-11-04 12:00:00' });
    await T('sentback', { status: 'failed', failureReason: 'Returned to seller', updatedAt: '2026-11-04 13:00:00' });
    await T('missing', { kind: 'transfer', status: 'failed', riderId: 'r2', failureReason: 'Parcel missing from run TR-0001.', pickedUpAt: '2026-11-04 08:00:00', updatedAt: '2026-11-04 14:00:00' });
    await T('open', {});
    await ds.query(`INSERT INTO parcel_scans VALUES ('s1','p1','delivered','pickup'), ('s2','p2','delivered','pickup'), ('s3','p1','delivered','dropoff'), ('s4','p9','waiting','pickup')`);
  });
  afterEach(async () => ds.destroy());

  it('creates the ledger with its four indexes and the three position columns on users', async () => {
    await run('up');
    const cols = (await ds.query(`PRAGMA table_info("delivery_task_events")`)).map((c: { name: string }) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['id', 'taskId', 'orderId', 'orderReference', 'kind', 'type', 'riderId', 'actorId', 'actorRole', 'hubId', 'lat', 'lng', 'parcelCount', 'parcelIds', 'reason', 'meta', 'at']));
    const idx = (await ds.query(`PRAGMA index_list("delivery_task_events")`)).map((i: { name: string }) => i.name);
    expect(idx).toEqual(expect.arrayContaining(['IDX_dte_taskId', 'IDX_dte_rider_at', 'IDX_dte_orderId', 'IDX_dte_hub_at']));
    expect((await ds.query(`PRAGMA table_info("users")`)).map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(['lastLat', 'lastLng', 'lastPositionAt']));
  });

  it('back-fills assigned / picked_up / delivered / scanned_in / failed / voided / returned from the task times, all marked backfilled', async () => {
    await run('up');
    expect((await events('delivered')).map((e) => [e.type, e.riderId, e.at.slice(0, 19)])).toEqual([
      ['assigned', 'r1', '2026-11-01 08:00:00'], // the task's creation: before the pick-up for certain
      ['picked_up', 'r1', '2026-11-02 09:00:00'],
      ['delivered', 'r1', '2026-11-02 11:30:00'],
    ]);
    expect((await events('hubbound')).map((e) => e.type)).toEqual(['assigned', 'picked_up', 'scanned_in']);
    expect((await events('waiting')).map((e) => [e.type, e.at.slice(0, 19)])).toEqual([['assigned', '2026-11-03 07:00:00']]); // still waiting: its last update
    expect((await events('failed')).map((e) => [e.type, e.reason])).toEqual([['assigned', null], ['failed', 'Customer not reachable']]);
    expect((await events('cancelled')).map((e) => [e.type, e.riderId, e.reason])).toEqual([['voided', null, 'Order cancelled']]);
    expect((await events('sentback')).map((e) => e.type)).toEqual(['returned']);
    expect((await events('missing')).map((e) => e.type)).toEqual(['assigned', 'picked_up', 'voided']);
    expect(await events('open')).toEqual([]);
    const all = (await ds.query(`SELECT meta, actorId, lat, hubId FROM delivery_task_events`)) as { meta: string; actorId: string | null; lat: number | null; hubId: string }[];
    expect(all).toHaveLength(3 + 3 + 1 + 2 + 1 + 1 + 3);
    for (const e of all) {
      expect(JSON.parse(e.meta).backfilled).toBe(true);
      expect(e.actorId).toBeNull();
      expect(e.lat).toBeNull();
      expect(e.hubId).toBe('h1');
    }
  });

  it('counts the boxes scanned on the task (1 when none)', async () => {
    await run('up');
    expect((await events('delivered')).map((e) => e.parcelCount)).toEqual([2, 2, 2]);
    expect((await events('waiting'))[0].parcelCount).toBe(1);
    expect((await events('failed'))[0].parcelCount).toBe(1);
  });

  it('runs twice without duplicating anything, and can be reverted and applied again', async () => {
    await run('up');
    await run('up');
    expect(await ds.query(`SELECT COUNT(*) AS n FROM delivery_task_events`)).toEqual([{ n: 14 }]);
    await run('down');
    expect(await ds.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'delivery_task_events'`)).toEqual([]);
    expect((await ds.query(`PRAGMA table_info("users")`)).map((c: { name: string }) => c.name)).not.toContain('lastLat');
    await run('up');
    expect(await ds.query(`SELECT COUNT(*) AS n FROM delivery_task_events`)).toEqual([{ n: 14 }]);
  });

  it('works on a database with no tasks at all', async () => {
    await ds.query(`DROP TABLE delivery_tasks`);
    await run('up');
    expect(await ds.query(`SELECT COUNT(*) AS n FROM delivery_task_events`)).toEqual([{ n: 0 }]);
  });
});
