import { PaymentsService } from './payments.service';

/** pawaPay's payout callbacks go to EVERY owner of payouts (sellers, riders): each ignores an id that is not its own. */
describe('PaymentsService payout callbacks', () => {
  const id = '3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
  const body = Buffer.from(JSON.stringify({ payoutId: id, status: 'COMPLETED' }));
  const req = { method: 'POST', authority: 'x', path: '/p' };

  it('asks every registered handler, in order, with the payout id', async () => {
    const seen: string[] = [];
    const fake = { pawapay: { verifySignatures: false }, payoutCallbacks: [] as ((id: string) => Promise<void>)[] };
    PaymentsService.prototype.registerPayoutCallbackHandler.call(fake, async (ref) => void seen.push(`sellers:${ref}`));
    PaymentsService.prototype.registerPayoutCallbackHandler.call(fake, async (ref) => void seen.push(`riders:${ref}`));
    const out = await PaymentsService.prototype.handlePawapayCallback.call(fake, body, {}, req);
    expect(out).toEqual({ kind: 'payouts', id });
    expect(seen).toEqual([`sellers:${id}`, `riders:${id}`]);
  });

  it('is fine with no handler, and refuses when pawaPay is not configured', async () => {
    expect(await PaymentsService.prototype.handlePawapayCallback.call({ pawapay: { verifySignatures: false }, payoutCallbacks: [] }, body, {}, req)).toEqual({ kind: 'payouts', id });
    await expect(PaymentsService.prototype.handlePawapayCallback.call({ pawapay: null, payoutCallbacks: [] }, body, {}, req)).rejects.toThrow('pawaPay is not configured.');
  });
});
