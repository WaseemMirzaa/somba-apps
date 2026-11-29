import { DataSource } from 'typeorm';
import { ReturnTripSettings1793630000001 } from './migrations/1793630000001-ReturnTripSettings';

describe('ReturnTripSettings migration (SQLite)', () => {
  let ds: DataSource;
  const run = async (dir: 'up' | 'down') => {
    const q = ds.createQueryRunner();
    try {
      await new ReturnTripSettings1793630000001()[dir](q);
    } finally {
      await q.release();
    }
  };
  const cols = async () => (await ds.query(`PRAGMA table_info("hub_ops_settings")`)).map((c: { name: string }) => c.name) as string[];

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: false });
    await ds.initialize();
    await ds.query(`CREATE TABLE "hub_ops_settings" ("hubId" varchar PRIMARY KEY NOT NULL, "autoAssignRule" varchar NOT NULL DEFAULT 'least_busy')`);
    await ds.query(`INSERT INTO hub_ops_settings (hubId) VALUES ('h1')`);
  });
  afterEach(async () => ds.destroy());

  it('adds the radius (default 3) and the bag capacities (null) and keeps existing rows on their defaults', async () => {
    await run('up');
    expect(await cols()).toEqual(expect.arrayContaining(['returnTripRadiusKm', 'bagCapacity']));
    const [row] = await ds.query(`SELECT returnTripRadiusKm, bagCapacity, autoAssignRule FROM hub_ops_settings WHERE hubId = 'h1'`);
    expect(row).toEqual({ returnTripRadiusKm: 3, bagCapacity: null, autoAssignRule: 'least_busy' });
  });

  it('runs twice without error and goes down cleanly', async () => {
    await run('up');
    await run('up');
    await run('down');
    expect(await cols()).not.toEqual(expect.arrayContaining(['returnTripRadiusKm']));
    expect(await cols()).not.toEqual(expect.arrayContaining(['bagCapacity']));
    await run('down');
  });

  it('does nothing where the table does not exist', async () => {
    await ds.query(`DROP TABLE hub_ops_settings`);
    await run('up');
    await run('down');
  });
});
