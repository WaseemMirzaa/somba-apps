import { MigrationInterface, QueryRunner, Table, TableColumn, TableIndex } from 'typeorm';

/**
 * Rider payouts by mobile money and clawback adjustments (R7 / F3).
 *
 * Up:
 *  - `users.payoutPhone` (text NULL, encrypted by the application), `payoutOperator` (varchar 24 NULL: a pawaPay provider code) and
 *    `payoutUpdatedAt` (datetime NULL): the number a rider is paid on;
 *  - `rider_earnings.payoutId` (varchar 36 NULL: the payout a `sending` / paid line belongs to), `payoutNote` (varchar 200 NULL: why the
 *    last payout failed) `adjustsId` (varchar 36 NULL: the paid line a negative adjustment line claws back) and `adjustReason` (varchar 200 NULL), with an index on
 *    `payoutId` and on `adjustsId`. The line status gains the value `sending` (a varchar column: no schema change);
 *  - creates `rider_payouts`: one row per mobile-money payout (rider, reference, net amount, the line ids, a snapshot of the number and
 *    network, the pawaPay id and receipt, status `requested` | `sending` | `paid` | `failed`, the failure reason, who created it).
 *
 * Nothing is back-filled. QueryRunner API only (MySQL in production, SQLite in tests); each step checks what exists, so a second run
 * changes nothing. Down drops the table and the columns (payout history cannot be restored).
 */
const USER_COLUMNS = [
  new TableColumn({ name: 'payoutPhone', type: 'text', isNullable: true }),
  new TableColumn({ name: 'payoutOperator', type: 'varchar', length: '24', isNullable: true }),
  new TableColumn({ name: 'payoutUpdatedAt', type: 'datetime', isNullable: true }),
];
const EARNING_COLUMNS = [
  new TableColumn({ name: 'payoutId', type: 'varchar', length: '36', isNullable: true }),
  new TableColumn({ name: 'payoutNote', type: 'varchar', length: '200', isNullable: true }),
  new TableColumn({ name: 'adjustsId', type: 'varchar', length: '36', isNullable: true }),
  new TableColumn({ name: 'adjustReason', type: 'varchar', length: '200', isNullable: true }),
];

export class RiderPayouts1793640000001 implements MigrationInterface {
  name = 'RiderPayouts1793640000001';

  public async up(q: QueryRunner): Promise<void> {
    if (await q.hasTable('users')) {
      for (const c of USER_COLUMNS) if (!(await q.hasColumn('users', c.name))) await q.addColumn('users', c.clone());
    }
    if (await q.hasTable('rider_earnings')) {
      for (const c of EARNING_COLUMNS) if (!(await q.hasColumn('rider_earnings', c.name))) await q.addColumn('rider_earnings', c.clone());
      const table = await q.getTable('rider_earnings');
      if (!table?.indices.some((i) => i.name === 'IDX_rider_earnings_payout')) await q.createIndex('rider_earnings', new TableIndex({ name: 'IDX_rider_earnings_payout', columnNames: ['payoutId'] }));
      if (!table?.indices.some((i) => i.name === 'IDX_rider_earnings_adjusts')) await q.createIndex('rider_earnings', new TableIndex({ name: 'IDX_rider_earnings_adjusts', columnNames: ['adjustsId'] }));
    }
    if (await q.hasTable('rider_payouts')) return;
    await q.createTable(
      new Table({
        name: 'rider_payouts',
        columns: [
          { name: 'id', type: 'varchar', length: '36', isPrimary: true },
          { name: 'riderId', type: 'varchar', length: '36', isNullable: false },
          { name: 'reference', type: 'varchar', length: '24', isNullable: false },
          { name: 'amountUsd', type: 'double', isNullable: false },
          { name: 'lineIds', type: 'text', isNullable: false },
          { name: 'lineCount', type: 'int', isNullable: false, default: 0 },
          { name: 'phone', type: 'text', isNullable: false },
          { name: 'provider', type: 'varchar', length: '24', isNullable: false },
          { name: 'providerRef', type: 'varchar', length: '36', isNullable: true },
          { name: 'receiptRef', type: 'varchar', length: '80', isNullable: true },
          { name: 'status', type: 'varchar', length: '12', isNullable: false, default: "'requested'" },
          { name: 'failureReason', type: 'varchar', length: '250', isNullable: true },
          { name: 'createdBy', type: 'varchar', length: '40', isNullable: false },
          { name: 'paidAt', type: 'datetime', isNullable: true },
          { name: 'createdAt', type: 'datetime', isNullable: false, default: 'CURRENT_TIMESTAMP' },
          { name: 'updatedAt', type: 'datetime', isNullable: false, default: 'CURRENT_TIMESTAMP' },
        ],
      }),
      true,
    );
    await q.createIndex('rider_payouts', new TableIndex({ name: 'IDX_rider_payouts_rider', columnNames: ['riderId', 'createdAt'] }));
    await q.createIndex('rider_payouts', new TableIndex({ name: 'IDX_rider_payouts_status', columnNames: ['status'] }));
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await q.hasTable('rider_payouts')) await q.dropTable('rider_payouts', true, true, true);
    if (await q.hasTable('rider_earnings')) {
      const table = await q.getTable('rider_earnings');
      for (const name of ['IDX_rider_earnings_adjusts', 'IDX_rider_earnings_payout']) if (table?.indices.some((i) => i.name === name)) await q.dropIndex('rider_earnings', name);
      for (const c of [...EARNING_COLUMNS].reverse()) if (await q.hasColumn('rider_earnings', c.name)) await q.dropColumn('rider_earnings', c.name);
    }
    if (await q.hasTable('users')) {
      for (const c of [...USER_COLUMNS].reverse()) if (await q.hasColumn('users', c.name)) await q.dropColumn('users', c.name);
    }
  }
}
