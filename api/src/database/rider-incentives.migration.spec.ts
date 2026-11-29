import { DataSource } from 'typeorm';
import { RiderIncentives1793620000001 } from './migrations/1793620000001-RiderIncentives';

describe('RiderIncentives migration (SQLite)', () => {
  let ds: DataSource;
  const run = async (dir: 'up' | 'down') => {
    const q = ds.createQueryRunner();
    try {
      await new RiderIncentives1793620000001()[dir](q);
    } finally {
      await q.release();
    }
  };
  const cols = async (table: string) => ((await ds.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
  const indexes = async () => ((await ds.query(`PRAGMA index_list("rider_earnings")`)) as { name: string; unique: number }[]).filter((i) => !i.name.startsWith('sqlite_'));
  const insert = (id: string, eventId: string, basis: string) =>
    ds.query(
      `INSERT INTO rider_earnings (id, riderId, traceEventId, taskId, orderReference, kind, basis, parcels, rateUsd, amountUsd, status, periodStart, periodEnd, earnedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, 'r1', eventId, 't1', 'KOM-1', 'express', basis, 1, 0.5, 0.5, 'pending', '2026-11-22 23:00:00', '2026-11-29 23:00:00', '2026-11-25 10:00:00.000'],
    );

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: false });
    await ds.initialize();
    await ds.query(`CREATE TABLE "hub_ops_settings" ("hubId" varchar PRIMARY KEY NOT NULL, "batchSize" integer NOT NULL DEFAULT 20)`);
    await ds.query(`INSERT INTO hub_ops_settings (hubId, batchSize) VALUES ('h1', 33)`);
  });
  afterEach(async () => ds.destroy());

  it('up creates the ledger with its indexes and the two warehouse rate columns, keeping existing rows', async () => {
    await run('up');
    expect(await cols('rider_earnings')).toEqual(
      expect.arrayContaining(['id', 'riderId', 'hubId', 'traceEventId', 'taskId', 'orderReference', 'kind', 'basis', 'parcels', 'codes', 'rateUsd', 'amountUsd', 'status', 'periodStart', 'periodEnd', 'earnedAt', 'approvedAt', 'approvedById', 'paidAt', 'paidById', 'paidRef', 'voidReason', 'voidedAt', 'voidedById', 'createdAt']),
    );
    expect((await indexes()).map((i) => i.name).sort()).toEqual(['IDX_rider_earnings_hub', 'IDX_rider_earnings_period_status', 'IDX_rider_earnings_rider_period', 'IDX_rider_earnings_task', 'UQ_rider_earnings_event_basis']);
    expect(await cols('hub_ops_settings')).toEqual(expect.arrayContaining(['ratePickupUsd', 'rateDeliveryUsd']));
    expect(await ds.query(`SELECT batchSize, ratePickupUsd, rateDeliveryUsd FROM hub_ops_settings`)).toEqual([{ batchSize: 33, ratePickupUsd: null, rateDeliveryUsd: null }]);
  });

  it('one trace event credits a basis once: the same event + basis is refused, the other basis of an express handover is not', async () => {
    await run('up');
    await insert('e1', 'ev1', 'delivery');
    await insert('e2', 'ev1', 'pickup');
    await expect(insert('e3', 'ev1', 'delivery')).rejects.toThrow(/UNIQUE/);
    const [{ status }] = await ds.query(`SELECT status FROM rider_earnings WHERE id = 'e1'`);
    expect(status).toBe('pending');
  });

  it('runs twice without changing anything, and tolerates a database with no hub settings table', async () => {
    await run('up');
    await insert('e1', 'ev1', 'delivery');
    await run('up');
    expect(await ds.query(`SELECT COUNT(*) AS n FROM rider_earnings`)).toEqual([{ n: 1 }]);
    const bare = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: false });
    await bare.initialize();
    const q = bare.createQueryRunner();
    await new RiderIncentives1793620000001().up(q);
    expect(await q.hasTable('rider_earnings')).toBe(true);
    await q.release();
    await bare.destroy();
  });

  it('down drops the ledger and the two columns, and the other settings survive', async () => {
    await run('up');
    await run('down');
    expect(await ds.query(`SELECT name FROM sqlite_master WHERE name = 'rider_earnings'`)).toEqual([]);
    expect(await cols('hub_ops_settings')).toEqual(['hubId', 'batchSize']);
    await run('down');
    await run('up');
    expect(await cols('hub_ops_settings')).toEqual(expect.arrayContaining(['ratePickupUsd']));
  });
});
