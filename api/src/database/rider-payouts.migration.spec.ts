import { DataSource } from 'typeorm';
import { RiderPayouts1793640000001 } from './migrations/1793640000001-RiderPayouts';

describe('RiderPayouts migration (SQLite)', () => {
  let ds: DataSource;
  const run = async (dir: 'up' | 'down') => {
    const q = ds.createQueryRunner();
    try {
      await new RiderPayouts1793640000001()[dir](q);
    } finally {
      await q.release();
    }
  };
  const cols = async (table: string) => ((await ds.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
  const indexes = async (table: string) => ((await ds.query(`PRAGMA index_list("${table}")`)) as { name: string }[]).map((i) => i.name).filter((n) => !n.startsWith('sqlite_'));

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: false });
    await ds.initialize();
    await ds.query(`CREATE TABLE "users" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL)`);
    await ds.query(`INSERT INTO users (id, name) VALUES ('u1', 'Awa')`);
    await ds.query(`CREATE TABLE "rider_earnings" ("id" varchar PRIMARY KEY NOT NULL, "status" varchar NOT NULL DEFAULT 'approved', "amountUsd" double NOT NULL)`);
    await ds.query(`INSERT INTO rider_earnings (id, status, amountUsd) VALUES ('e1', 'paid', 1.5)`);
  });
  afterEach(async () => ds.destroy());

  it('up adds the payout number to users, the payout and adjustment links to the lines, and the payout table, keeping every row', async () => {
    await run('up');
    expect(await cols('users')).toEqual(expect.arrayContaining(['payoutPhone', 'payoutOperator', 'payoutUpdatedAt']));
    expect(await cols('rider_earnings')).toEqual(expect.arrayContaining(['payoutId', 'payoutNote', 'adjustsId', 'adjustReason']));
    expect(await indexes('rider_earnings')).toEqual(expect.arrayContaining(['IDX_rider_earnings_payout', 'IDX_rider_earnings_adjusts']));
    expect(await cols('rider_payouts')).toEqual(
      expect.arrayContaining(['id', 'riderId', 'reference', 'amountUsd', 'lineIds', 'lineCount', 'phone', 'provider', 'providerRef', 'receiptRef', 'status', 'failureReason', 'createdBy', 'paidAt', 'createdAt', 'updatedAt']),
    );
    expect(await indexes('rider_payouts')).toEqual(expect.arrayContaining(['IDX_rider_payouts_rider', 'IDX_rider_payouts_status']));
    expect(await ds.query(`SELECT id, name, payoutPhone, payoutOperator FROM users`)).toEqual([{ id: 'u1', name: 'Awa', payoutPhone: null, payoutOperator: null }]);
    expect(await ds.query(`SELECT id, status, amountUsd, payoutId, adjustsId FROM rider_earnings`)).toEqual([{ id: 'e1', status: 'paid', amountUsd: 1.5, payoutId: null, adjustsId: null }]);
  });

  it('accepts a payout row, and the line status column takes the new `sending` value', async () => {
    await run('up');
    await ds.query(`INSERT INTO rider_payouts (id, riderId, reference, amountUsd, lineIds, phone, provider, createdBy) VALUES ('p1', 'u1', 'RP-1', 3, '["e1"]', 'enc', 'AIRTEL_COD', 'f1')`);
    expect(await ds.query(`SELECT status, lineCount FROM rider_payouts`)).toEqual([{ status: 'requested', lineCount: 0 }]);
    await ds.query(`UPDATE rider_earnings SET status = 'sending', payoutId = 'p1' WHERE id = 'e1'`);
    expect(await ds.query(`SELECT status, payoutId FROM rider_earnings`)).toEqual([{ status: 'sending', payoutId: 'p1' }]);
  });

  it('runs twice without changing anything, and tolerates a database that has none of the tables', async () => {
    await run('up');
    await run('up');
    expect(await ds.query(`SELECT COUNT(*) AS n FROM rider_earnings`)).toEqual([{ n: 1 }]);
    const bare = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: false });
    await bare.initialize();
    const q = bare.createQueryRunner();
    await new RiderPayouts1793640000001().up(q);
    expect(await q.hasTable('rider_payouts')).toBe(true);
    await q.release();
    await bare.destroy();
  });

  it('down removes everything it added and the other columns survive; up works again after', async () => {
    await run('up');
    await run('down');
    expect(await cols('users')).toEqual(['id', 'name']);
    expect(await cols('rider_earnings')).toEqual(['id', 'status', 'amountUsd']);
    expect(await ds.query(`SELECT name FROM sqlite_master WHERE name = 'rider_payouts'`)).toEqual([]);
    await run('down');
    await run('up');
    expect(await cols('users')).toEqual(expect.arrayContaining(['payoutPhone']));
  });
});
