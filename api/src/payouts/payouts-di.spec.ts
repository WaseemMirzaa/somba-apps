import 'reflect-metadata';
import { PaymentsService } from '../payments/payments.service';
import { RiderPayoutsService } from '../incentives/rider-payouts.service';
import { PayoutsService } from './payouts.service';

/**
 * Both payout owners must receive PaymentsService from Nest, or pawaPay's payout callbacks never reach them (only the 2-minute
 * status check would settle a payout). A constructor parameter typed `PaymentsService | null` erases the type Nest injects by
 * (emitted as `Object`), so the token has to come from `@Inject(PaymentsService)` or from a plain `PaymentsService` type.
 */
function tokensOf(cls: abstract new (...args: never[]) => unknown): unknown[] {
  const design = (Reflect.getMetadata('design:paramtypes', cls) as unknown[] | undefined) ?? [];
  const explicit = (Reflect.getMetadata('self:paramtypes', cls) as { index: number; param: unknown }[] | undefined) ?? [];
  return design.map((t, i) => explicit.find((e) => e.index === i)?.param ?? t);
}

describe('payout services get PaymentsService injected (pawaPay payout callbacks)', () => {
  it.each([
    ['PayoutsService (sellers)', PayoutsService],
    ['RiderPayoutsService (riders)', RiderPayoutsService],
  ])('%s asks Nest for PaymentsService by its class', (_name, cls) => {
    expect(tokensOf(cls as never)).toContain(PaymentsService);
  });
});
