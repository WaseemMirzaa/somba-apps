import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { DeliveryKind } from './delivery-task.entity';

/**
 * What happened to a leg. `assigned` / `unassigned` are the hand-overs between the desk and a rider (a reassignment writes an
 * `unassigned` row for the rider who lost the leg and an `assigned` row for the one who got it); `picked_up` / `in_transit` /
 * `delivered` / `failed` are the rider's moves; `scanned_in` is warehouse staff receiving a hub-bound leg (the rider's drop-off
 * is proven by it); `voided` is a leg closed because the order, the seller's lines or a transfer run were cancelled; `returned`
 * is a customer parcel sent back to its seller before a rider had it.
 */
export type TraceEventType = 'assigned' | 'unassigned' | 'picked_up' | 'in_transit' | 'delivered' | 'failed' | 'scanned_in' | 'voided' | 'returned';

export const TRACE_EVENT_TYPES: readonly TraceEventType[] = ['assigned', 'unassigned', 'picked_up', 'in_transit', 'delivered', 'failed', 'scanned_in', 'voided', 'returned'];

/**
 * The trace ledger: one append-only row per status change of a delivery task (who held the leg, who acted, where the rider was,
 * how many parcels it carried). Rows are never edited or deleted. `backfilled` rows were rebuilt from the task's own timestamps
 * when the ledger was introduced (no actor, no position).
 *
 * `parcelCount` is the number of box labels the leg carried (1 when it carried none); `parcelIds` is the JSON list of their codes.
 * `meta` is a JSON object for the rest (`backfilled`, `nextRiderId` on an `unassigned` row, `attempt`, ...).
 */
@Index('IDX_dte_taskId', ['taskId'])
@Index('IDX_dte_rider_at', ['riderId', 'at'])
@Index('IDX_dte_orderId', ['orderId'])
@Index('IDX_dte_hub_at', ['hubId', 'at'])
@Entity('delivery_task_events')
export class DeliveryTaskEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  taskId: string;

  @Column({ type: 'varchar', length: 36 })
  orderId: string;

  @Column({ type: 'varchar', length: 40 })
  orderReference: string;

  /** The task's kind (pickup, transfer, delivery, express, ...). */
  @Column({ type: 'varchar', length: 24 })
  kind: DeliveryKind;

  @Column({ type: 'varchar', length: 16 })
  type: TraceEventType;

  /** The rider the row is about (null for a leg nobody held). */
  @Column({ type: 'varchar', length: 36, nullable: true })
  riderId: string | null;

  /** Who did it: the rider, a warehouse member, an admin, or `system:...` (null for backfilled rows). */
  @Column({ type: 'varchar', length: 40, nullable: true })
  actorId: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  actorRole: string | null;

  /** The warehouse that manages the task. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  hubId: string | null;

  /** Where the rider was when they did it (their last known position), when known. */
  @Column({ type: 'float', nullable: true })
  lat: number | null;

  @Column({ type: 'float', nullable: true })
  lng: number | null;

  @Column({ type: 'int', default: 1 })
  parcelCount: number;

  @Column({ type: 'text', nullable: true })
  parcelIds: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  reason: string | null;

  @Column({ type: 'text', nullable: true })
  meta: string | null;

  /** Millisecond precision: two rows written in one call (an `unassigned` and an `assigned`) keep their order. */
  @Column({ type: 'datetime', precision: 3 })
  at: Date;
}
