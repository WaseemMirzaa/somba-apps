import { MigrationInterface, QueryRunner, Table, TableColumn, TableIndex } from 'typeorm';

/**
 * Per-parcel rider incentives (R6 / T2).
 *
 * Up:
 *  - creates `rider_earnings`: one row per credit a rider earned from a trace event (rider, warehouse, trace event, order, leg,
 *    basis `pickup` | `delivery`, parcels, the box codes counted, the rate and amount of the day, status
 *    `pending` | `approved` | `paid` | `voided`, the pay period, who approved / paid / voided and when, the payment reference).
 *    Unique key: (traceEventId, basis), so one event never credits the same basis twice (an express handover credits both bases);
 *    indexes: (riderId, periodStart), (periodStart, status), (hubId), (taskId);
 *  - adds `hub_ops_settings.ratePickupUsd` and `rateDeliveryUsd` (double NULL): a warehouse's own rates (null = the platform rate).
 *
 * Nothing is back-filled: incentives are off until an admin switches them on, and they credit only from then on.
 * QueryRunner API only (MySQL in production, SQLite in tests); each step checks what exists first, so a second run changes nothing.
 * Down drops the table and the two columns (the credits cannot be restored).
 */
const RATE_COLUMNS = [new TableColumn({ name: 'ratePickupUsd', type: 'double', isNullable: true }), new TableColumn({ name: 'rateDeliveryUsd', type: 'double', isNullable: true })];

export class RiderIncentives1793620000001 implements MigrationInterface {
  name = 'RiderIncentives1793620000001';

  public async up(q: QueryRunner): Promise<void> {
    if (await q.hasTable('hub_ops_settings')) {
      for (const c of RATE_COLUMNS) if (!(await q.hasColumn('hub_ops_settings', c.name))) await q.addColumn('hub_ops_settings', c.clone());
    }
    if (await q.hasTable('rider_earnings')) return;
    await q.createTable(
      new Table({
        name: 'rider_earnings',
        columns: [
          { name: 'id', type: 'varchar', length: '36', isPrimary: true },
          { name: 'riderId', type: 'varchar', length: '36', isNullable: false },
          { name: 'hubId', type: 'varchar', length: '36', isNullable: true },
          { name: 'traceEventId', type: 'varchar', length: '36', isNullable: false },
          { name: 'taskId', type: 'varchar', length: '36', isNullable: false },
          { name: 'orderReference', type: 'varchar', length: '40', isNullable: false },
          { name: 'kind', type: 'varchar', length: '24', isNullable: false },
          { name: 'basis', type: 'varchar', length: '12', isNullable: false },
          { name: 'parcels', type: 'int', isNullable: false, default: 1 },
          { name: 'codes', type: 'text', isNullable: true },
          { name: 'rateUsd', type: 'double', isNullable: false },
          { name: 'amountUsd', type: 'double', isNullable: false },
          { name: 'status', type: 'varchar', length: '12', isNullable: false, default: "'pending'" },
          { name: 'periodStart', type: 'datetime', isNullable: false },
          { name: 'periodEnd', type: 'datetime', isNullable: false },
          { name: 'earnedAt', type: 'datetime', precision: 3, isNullable: false },
          { name: 'approvedAt', type: 'datetime', isNullable: true },
          { name: 'approvedById', type: 'varchar', length: '40', isNullable: true },
          { name: 'paidAt', type: 'datetime', isNullable: true },
          { name: 'paidById', type: 'varchar', length: '40', isNullable: true },
          { name: 'paidRef', type: 'varchar', length: '80', isNullable: true },
          { name: 'voidReason', type: 'varchar', length: '200', isNullable: true },
          { name: 'voidedAt', type: 'datetime', isNullable: true },
          { name: 'voidedById', type: 'varchar', length: '40', isNullable: true },
          { name: 'createdAt', type: 'datetime', isNullable: false, default: 'CURRENT_TIMESTAMP' },
        ],
      }),
      true,
    );
    await q.createIndex('rider_earnings', new TableIndex({ name: 'UQ_rider_earnings_event_basis', columnNames: ['traceEventId', 'basis'], isUnique: true }));
    await q.createIndex('rider_earnings', new TableIndex({ name: 'IDX_rider_earnings_rider_period', columnNames: ['riderId', 'periodStart'] }));
    await q.createIndex('rider_earnings', new TableIndex({ name: 'IDX_rider_earnings_period_status', columnNames: ['periodStart', 'status'] }));
    await q.createIndex('rider_earnings', new TableIndex({ name: 'IDX_rider_earnings_hub', columnNames: ['hubId'] }));
    await q.createIndex('rider_earnings', new TableIndex({ name: 'IDX_rider_earnings_task', columnNames: ['taskId'] }));
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await q.hasTable('rider_earnings')) await q.dropTable('rider_earnings', true, true, true);
    if (await q.hasTable('hub_ops_settings')) {
      for (const c of [...RATE_COLUMNS].reverse()) if (await q.hasColumn('hub_ops_settings', c.name)) await q.dropColumn('hub_ops_settings', c.name);
    }
  }
}
