import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { DeliveryKind } from './delivery-task.entity';

/** What the rider is paid for: a parcel picked up (it reached the warehouse) or a parcel handed over to the customer. */
export type EarningBasis = 'pickup' | 'delivery';
export const EARNING_BASES: readonly EarningBasis[] = ['pickup', 'delivery'];

/**
 * `pending` (earned) -> `approved` (finance agreed) -> `paid` (money handed over, with a reference). `voided` ends a line at any step.
 * `sending` is the lock of a mobile-money payout in flight: the line cannot be approved, voided or paid again until pawaPay answers
 * (success: `paid`; failure: back to `approved` with the reason in `payoutNote`).
 */
export type EarningStatus = 'pending' | 'approved' | 'sending' | 'paid' | 'voided';
export const EARNING_STATUSES: readonly EarningStatus[] = ['pending', 'approved', 'sending', 'paid', 'voided'];

/**
 * The per-parcel incentive ledger (R6 / T2): one row per credit a rider earned, created from a trace event
 * (`delivery_task_events`) by the rules in `incentives/incentive-rules.ts`. A row is never edited: the amount and the rate are a
 * snapshot of the day it was earned; a reversal is a `voided` status with a reason, a payment a `paid` status with a reference.
 *
 * `traceEventId` + `basis` is the idempotency key (one event never credits the same basis twice; an express handover credits
 * two bases from one event). `codes` is the JSON list of the box codes the row counted: the same box on the sibling orders of
 * one label set is counted once per rider, kind and basis.
 */
@Index('UQ_rider_earnings_event_basis', ['traceEventId', 'basis'], { unique: true })
@Index('IDX_rider_earnings_rider_period', ['riderId', 'periodStart'])
@Index('IDX_rider_earnings_period_status', ['periodStart', 'status'])
@Index('IDX_rider_earnings_hub', ['hubId'])
@Index('IDX_rider_earnings_task', ['taskId'])
@Index('IDX_rider_earnings_payout', ['payoutId'])
@Index('IDX_rider_earnings_adjusts', ['adjustsId'])
@Entity('rider_earnings')
export class RiderEarning {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  riderId: string;

  /** The warehouse that manages the task (the one whose rate override applied). */
  @Column({ type: 'varchar', length: 36, nullable: true })
  hubId: string | null;

  @Column({ type: 'varchar', length: 36 })
  traceEventId: string;

  @Column({ type: 'varchar', length: 36 })
  taskId: string;

  @Column({ type: 'varchar', length: 40 })
  orderReference: string;

  /** The leg's kind (`pickup`, `delivery`, `express`, ...). */
  @Column({ type: 'varchar', length: 24 })
  kind: DeliveryKind;

  @Column({ type: 'varchar', length: 12 })
  basis: EarningBasis;

  /** Parcels counted (box labels; a leg with none counts 1). */
  @Column({ type: 'int', default: 1 })
  parcels: number;

  /** The box codes counted, JSON list (null for a leg with no label). */
  @Column({ type: 'text', nullable: true })
  codes: string | null;

  /** USD per parcel the day it was earned. */
  @Column({ type: 'double' })
  rateUsd: number;

  /** `parcels` x `rateUsd`, rounded to cents. */
  @Column({ type: 'double' })
  amountUsd: number;

  @Column({ type: 'varchar', length: 12, default: 'pending' })
  status: EarningStatus;

  /** Start of the pay period it belongs to (an instant: local Monday 00:00 of the warehouse), and its end (exclusive). */
  @Column({ type: 'datetime' })
  periodStart: Date;

  @Column({ type: 'datetime' })
  periodEnd: Date;

  /** When the trace event happened (the day the parcel was scanned in or handed over). */
  @Column({ type: 'datetime', precision: 3 })
  earnedAt: Date;

  @Column({ type: 'datetime', nullable: true })
  approvedAt: Date | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  approvedById: string | null;

  @Column({ type: 'datetime', nullable: true })
  paidAt: Date | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  paidById: string | null;

  /** The payment reference the finance admin typed (cash receipt, mobile-money transaction id). */
  @Column({ type: 'varchar', length: 80, nullable: true })
  paidRef: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  voidReason: string | null;

  @Column({ type: 'datetime', nullable: true })
  voidedAt: Date | null;

  /** Who voided it: a user id, or `system` when a reversed leg voided it. */
  @Column({ type: 'varchar', length: 40, nullable: true })
  voidedById: string | null;

  /** The rider payout (`rider_payouts`) this line is locked into while `sending`, and settled by once `paid` through pawaPay. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  payoutId: string | null;

  /** Why the last mobile-money payout of this line failed (the line is back to `approved`). */
  @Column({ type: 'varchar', length: 200, nullable: true })
  payoutNote: string | null;

  /**
   * Set on a negative ADJUSTMENT line: the already-paid line whose delivery was reversed. Amount and parcels are negative, the basis
   * is the original's, the period is the one the reversal happened in (a paid line is never edited).
   */
  @Column({ type: 'varchar', length: 36, nullable: true })
  adjustsId: string | null;

  /** On an adjustment line: why the delivery was reversed (`Delivery not received (dispute DSP-1234)`). */
  @Column({ type: 'varchar', length: 200, nullable: true })
  adjustReason: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
