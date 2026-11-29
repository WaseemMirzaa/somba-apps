import { MigrationInterface, QueryRunner, Table, TableColumn, TableIndex } from 'typeorm';

/**
 * Trace ledger and rider position (R6 / T1).
 *
 * Up:
 *  - creates `delivery_task_events`: one append-only row per status change of a delivery task (who held the leg, who acted,
 *    where the rider was, how many parcels). Indexes: (taskId), (riderId, at), (orderId), (hubId, at);
 *  - adds `users.lastLat`, `users.lastLng` (float NULL) and `users.lastPositionAt` (datetime NULL): a rider's last known position;
 *  - back-fills the ledger from the timestamps the tasks already carry, so history exists from day one. Every back-filled row has
 *    `meta = {"backfilled":true,...}`, no actor and no position:
 *      assigned   one per task that has a rider (time: the task's creation when it moved on, its last update while it waits);
 *      picked_up  one per task with `pickedUpAt` (time: `pickedUpAt`);
 *      scanned_in one per delivered warehouse-bound leg (pickup, transfer, return pickup, return transfer: staff scanned it in),
 *      delivered  one per delivered leg that ends with the rider (delivery, express, return to seller, replacement) (time: `deliveredAt`);
 *      failed     one per failed task (time: its last update); a task closed by a void ("Order cancelled", "Seller cancelled",
 *                 "Refunded", "Parcel missing from run ...") is `voided`, a parcel sent back to its seller is `returned`.
 *    `parcelCount` is the number of distinct boxes scanned on the task (1 when none were).
 *
 * Written with the QueryRunner API (no MySQL-only SQL), so it runs on MySQL in production and SQLite in tests. Each step checks
 * what exists first, so a second run changes nothing (the back-fill only runs when the table is created by this run).
 * Down drops the table and the three columns (the rows cannot be restored).
 */
const COLUMNS = [
  new TableColumn({ name: 'lastLat', type: 'float', isNullable: true }),
  new TableColumn({ name: 'lastLng', type: 'float', isNullable: true }),
  new TableColumn({ name: 'lastPositionAt', type: 'datetime', isNullable: true }),
];

const sqliteOf = (q: QueryRunner) => q.connection.options.type === 'better-sqlite3' || q.connection.options.type === 'sqlite';

export class DeliveryTaskEvents1793610000001 implements MigrationInterface {
  name = 'DeliveryTaskEvents1793610000001';

  public async up(q: QueryRunner): Promise<void> {
    const sqlite = sqliteOf(q);
    if (await q.hasTable('users')) {
      for (const c of COLUMNS) if (!(await q.hasColumn('users', c.name))) await q.addColumn('users', c.clone());
    }

    if (!(await q.hasTable('delivery_task_events'))) {
      await q.createTable(
        new Table({
          name: 'delivery_task_events',
          columns: [
            { name: 'id', type: 'varchar', length: '36', isPrimary: true },
            { name: 'taskId', type: 'varchar', length: '36', isNullable: false },
            { name: 'orderId', type: 'varchar', length: '36', isNullable: false },
            { name: 'orderReference', type: 'varchar', length: '40', isNullable: false },
            { name: 'kind', type: 'varchar', length: '24', isNullable: false },
            { name: 'type', type: 'varchar', length: '16', isNullable: false },
            { name: 'riderId', type: 'varchar', length: '36', isNullable: true },
            { name: 'actorId', type: 'varchar', length: '40', isNullable: true },
            { name: 'actorRole', type: 'varchar', length: '40', isNullable: true },
            { name: 'hubId', type: 'varchar', length: '36', isNullable: true },
            { name: 'lat', type: 'float', isNullable: true },
            { name: 'lng', type: 'float', isNullable: true },
            { name: 'parcelCount', type: 'int', isNullable: false, default: 1 },
            { name: 'parcelIds', type: 'text', isNullable: true },
            { name: 'reason', type: 'varchar', length: '200', isNullable: true },
            { name: 'meta', type: 'text', isNullable: true },
            sqlite ? { name: 'at', type: 'datetime', isNullable: false } : { name: 'at', type: 'datetime', precision: 3, isNullable: false },
          ],
        }),
        true,
      );
      await q.createIndex('delivery_task_events', new TableIndex({ name: 'IDX_dte_taskId', columnNames: ['taskId'] }));
      await q.createIndex('delivery_task_events', new TableIndex({ name: 'IDX_dte_rider_at', columnNames: ['riderId', 'at'] }));
      await q.createIndex('delivery_task_events', new TableIndex({ name: 'IDX_dte_orderId', columnNames: ['orderId'] }));
      await q.createIndex('delivery_task_events', new TableIndex({ name: 'IDX_dte_hub_at', columnNames: ['hubId', 'at'] }));
      await this.backfill(q);
    }
  }

  /** History from the task rows: see the class comment for what is written and when. */
  private async backfill(q: QueryRunner): Promise<void> {
    if (!(await q.hasTable('delivery_tasks'))) return;
    const e = (n: string) => q.connection.driver.escape(n);
    const t = (c: string) => `t.${e(c)}`;
    const uuid = uuidExpr(q);
    const scans = (await q.hasTable('parcel_scans'))
      ? `COALESCE(NULLIF((SELECT COUNT(DISTINCT s.${e('parcelId')}) FROM ${e('parcel_scans')} s WHERE s.${e('taskId')} = ${t('id')}), 0), 1)`
      : '1';
    const meta = (extra = '') => `'{"backfilled":true${extra}}'`;
    const hubBound = `${t('kind')} IN ('pickup','transfer','return_pickup','return_transfer')`;
    const voidReason = `(${t('failureReason')} IN ('Order cancelled','Seller cancelled','Refunded') OR ${t('failureReason')} LIKE 'Parcel missing%')`;
    const insert = (type: string, at: string, where: string, extra = '', rider = t('riderId'), reason = 'NULL') =>
      q.query(
        `INSERT INTO ${e('delivery_task_events')} (${['id', 'taskId', 'orderId', 'orderReference', 'kind', 'type', 'riderId', 'hubId', 'parcelCount', 'reason', 'meta', 'at'].map(e).join(', ')})
         SELECT ${uuid}, ${t('id')}, ${t('orderId')}, ${t('orderReference')}, ${t('kind')}, ${type}, ${rider}, ${t('hubId')}, ${scans}, ${reason}, ${meta(extra)}, ${at}
         FROM ${e('delivery_tasks')} t WHERE ${where}`,
      );

    // assigned: a task that has a rider. A task that moved on was assigned some time after it was made (its creation is the earliest
    // time that is certainly before the pick-up); one that is still waiting for the pick-up was assigned about when it last changed.
    await insert("'assigned'", `CASE WHEN ${t('status')} = 'assigned' THEN ${t('updatedAt')} ELSE ${t('createdAt')} END`, `${t('riderId')} IS NOT NULL`, ',"approximate":true');
    await insert("'picked_up'", t('pickedUpAt'), `${t('pickedUpAt')} IS NOT NULL AND ${t('riderId')} IS NOT NULL`);
    await insert(`CASE WHEN ${hubBound} THEN 'scanned_in' ELSE 'delivered' END`, `COALESCE(${t('deliveredAt')}, ${t('receivedAt')}, ${t('updatedAt')})`, `${t('status')} = 'delivered'`);
    await insert(
      `CASE WHEN ${t('failureReason')} = 'Returned to seller' THEN 'returned' WHEN ${voidReason} THEN 'voided' ELSE 'failed' END`,
      t('updatedAt'),
      `${t('status')} = 'failed'`,
      ',"approximate":true',
      t('riderId'),
      t('failureReason'),
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await q.hasTable('delivery_task_events')) await q.dropTable('delivery_task_events', true, true, true);
    if (await q.hasTable('users')) {
      for (const c of [...COLUMNS].reverse()) if (await q.hasColumn('users', c.name)) await q.dropColumn('users', c.name);
    }
  }
}

/** A uuid made by the database itself, per row (MySQL has UUID(); SQLite builds one from random bytes). */
function uuidExpr(q: QueryRunner): string {
  return sqliteOf(q)
    ? `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))`
    : 'UUID()';
}
