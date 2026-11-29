import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { encryptedColumn } from '../../common/crypto/field-crypto';

/**
 * `requested` (lines locked, not sent yet) -> `sending` (pawaPay accepted it, or did not answer: the status check settles it) ->
 * `paid` | `failed`. A failed payout returns its lines to `approved`; a paid one makes them `paid`.
 */
export type RiderPayoutStatus = 'requested' | 'sending' | 'paid' | 'failed';
export const RIDER_PAYOUT_STATUSES: readonly RiderPayoutStatus[] = ['requested', 'sending', 'paid', 'failed'];

/**
 * One mobile-money payout of a rider's approved incentive lines through pawaPay (docs/contracts/rider-incentives.md section 9).
 * `id` IS the pawaPay payout id (a UUID), so sending the same payout twice is a duplicate pawaPay ignores. The phone number and the
 * network are a snapshot of the day it was sent: a later edit of the rider's number never changes a payout.
 */
@Index('IDX_rider_payouts_rider', ['riderId', 'createdAt'])
@Index('IDX_rider_payouts_status', ['status'])
@Entity('rider_payouts')
export class RiderPayout {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  riderId: string;

  /** Our own reference (`RP-…`): the clientReferenceId pawaPay shows. */
  @Column({ type: 'varchar', length: 24 })
  reference: string;

  /** The net total of the lines (adjustments included), USD. */
  @Column({ type: 'double' })
  amountUsd: number;

  /** JSON list of the line ids. */
  @Column({ type: 'text' })
  lineIds: string;

  @Column({ type: 'int', default: 0 })
  lineCount: number;

  /** The number it was sent to (E.164), encrypted at rest. */
  @Column({ type: 'text', transformer: encryptedColumn })
  phone: string;

  /** The pawaPay provider code used (`AIRTEL_COD`, ...). */
  @Column({ type: 'varchar', length: 24 })
  provider: string;

  /** pawaPay's id of the payout (equal to `id`), set once it was sent. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  providerRef: string | null;

  /** The network's own receipt (pawaPay `providerTransactionId`) once it is paid. */
  @Column({ type: 'varchar', length: 80, nullable: true })
  receiptRef: string | null;

  @Column({ type: 'varchar', length: 12, default: 'requested' })
  status: RiderPayoutStatus;

  @Column({ type: 'varchar', length: 250, nullable: true })
  failureReason: string | null;

  @Column({ type: 'varchar', length: 40 })
  createdBy: string;

  @Column({ type: 'datetime', nullable: true })
  paidAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
