import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * Return-trip pickups (R6 / T3): two settings per warehouse on `hub_ops_settings`.
 *  - `returnTripRadiusKm` (double, default 3): how near a ready pickup must be to a rider (their position or last stop) to be
 *    offered / added to their round;
 *  - `bagCapacity` (text NULL): JSON `{ "bicycle": 12, ... }`, the boxes a rider's bag holds by vehicle type. NULL = the defaults in
 *    `logistics/return-trip-rules.ts`; a type missing from the JSON also uses its default.
 * Nothing is backfilled: a warehouse keeps `least_busy` (the rule column already exists) until a manager picks `near_rider`.
 * QueryRunner column API only (MySQL and SQLite); each step checks what exists. Down drops both columns.
 */
export class ReturnTripSettings1793630000001 implements MigrationInterface {
  name = 'ReturnTripSettings1793630000001';

  public async up(q: QueryRunner): Promise<void> {
    if (!(await q.hasTable('hub_ops_settings'))) return;
    if (!(await q.hasColumn('hub_ops_settings', 'returnTripRadiusKm'))) {
      await q.addColumn('hub_ops_settings', new TableColumn({ name: 'returnTripRadiusKm', type: 'double', isNullable: false, default: 3 }));
    }
    if (!(await q.hasColumn('hub_ops_settings', 'bagCapacity'))) {
      await q.addColumn('hub_ops_settings', new TableColumn({ name: 'bagCapacity', type: 'text', isNullable: true }));
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    if (!(await q.hasTable('hub_ops_settings'))) return;
    if (await q.hasColumn('hub_ops_settings', 'bagCapacity')) await q.dropColumn('hub_ops_settings', 'bagCapacity');
    if (await q.hasColumn('hub_ops_settings', 'returnTripRadiusKm')) await q.dropColumn('hub_ops_settings', 'returnTripRadiusKm');
  }
}
