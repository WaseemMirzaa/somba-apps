import { DataSource } from 'typeorm';
import { AuditLog, DeliveryTask, DeliveryTaskEvent, ENTITIES, Hub, HubOpsSettings, Parcel, RiderEarning, RiderPayout, Setting, User } from '../database/entities';
import { PawapayRejectedError, PawapayUnavailableError } from '../payments/pawapay.provider';
import { TraceService } from '../trace/trace.service';
import { IncentivesService, PayViewer } from './incentives.service';
import { NOT_CONNECTED, RiderPayoutsService } from './rider-payouts.service';
import { maskPhone, normalizePhone } from './payout-account';

/**
 * Rider payouts by mobile money and the clawback of a reversed delivery, on a real (in-memory SQLite) schema with a fake pawaPay:
 * the payout number, who may read and write it, the idempotent send, the lock that makes a double payment impossible, the callback and
 * status-check settlements (success and failure), and the clawback rules (voided while open, a negative adjustment once paid).
 */
describe('rider payouts and clawback', () => {
  let ds: DataSource;
  let incentives: IncentivesService;
  let payouts: RiderPayoutsService;
  let offline: RiderPayoutsService;
  let hub: Hub;
  let rider: User;
  let rider2: User;
  let seq = 0;
  const notices: { userId: string; title: string; body: string }[] = [];
  const adminNotices: { title: string; body: string; audience?: string }[] = [];
  const notifications = {
    toUser: jest.fn(async (userId: string, n: { title: string; body: string }) => void notices.push({ userId, ...n })),
    toAdmins: jest.fn(async (n: { title: string; body: string }, audience?: string) => void adminNotices.push({ ...n, audience })),
  };
  const emitter = { toUser: jest.fn(), toRoles: jest.fn(), toHub: jest.fn() };
  const pawapay = {
    predictProvider: jest.fn(async (_phone: string): Promise<string> => 'AIRTEL_COD'),
    payout: jest.fn(async (_i: Record<string, unknown>): Promise<void> => undefined),
    check: jest.fn(async (_kind: string, _id: string): Promise<Record<string, unknown>> => ({ found: true, final: false, succeeded: false })),
  };
  const admin: PayViewer = { id: 'a1', role: 'admin', name: 'Admin' };
  const finance: PayViewer = { id: 'f1', role: 'admin_finance', name: 'Fiona' };
  const ops: PayViewer = { id: 'o1', role: 'admin_operations', name: 'Omar' };
  const manager = (): PayViewer => ({ id: 'm1', role: 'warehouse_staff', name: 'Manager', hubId: hub.id, tier: 'manager' });
  const PERIOD = '2026-11-23';

  const mkRider = (name: string, extra: Partial<User> = {}) => {
    const n = ++seq;
    return ds.getRepository(User).save(ds.getRepository(User).create({ emailHash: `h${n}`, email: `r${n}@t.test`, passwordHash: 'x', name, role: 'rider', hubId: hub.id, ...extra }));
  };
  /** An earning line straight into the ledger (the crediting rules have their own spec). */
  const line = async (o: Partial<RiderEarning> & { riderId?: string } = {}) => {
    const n = ++seq;
    return ds.getRepository(RiderEarning).save(
      ds.getRepository(RiderEarning).create({
        riderId: rider.id,
        hubId: hub.id,
        traceEventId: `ev-${n}`,
        taskId: `task-${n}`,
        orderReference: `KOM-${n}`,
        kind: 'delivery',
        basis: 'delivery',
        parcels: 2,
        codes: null,
        rateUsd: 0.5,
        amountUsd: 1,
        status: 'approved',
        periodStart: new Date('2026-11-22T23:00:00Z'),
        periodEnd: new Date('2026-11-29T23:00:00Z'),
        earnedAt: new Date('2026-11-25T10:00:00Z'),
        ...o,
      }),
    );
  };
  const reload = (id: string) => ds.getRepository(RiderEarning).findOneOrFail({ where: { id } });
  const statuses = async (...ids: string[]) => Promise.all(ids.map(async (id) => (await reload(id)).status));
  const payoutRows = () => ds.getRepository(RiderPayout).find({ order: { createdAt: 'ASC' } });
  const audits = async (action: string) => (await ds.getRepository(AuditLog).find({ where: { action } })).map((a) => a.detail);
  const withNumber = async (r = rider) => {
    await ds.getRepository(User).update({ id: r.id }, { payoutPhone: '+243812345678', payoutOperator: 'AIRTEL_COD' });
  };
  const final = (over: Record<string, unknown> = {}) => pawapay.check.mockResolvedValue({ found: true, final: true, succeeded: true, providerTransactionId: 'MP-RCPT-9', ...over });

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: ENTITIES, synchronize: true });
    await ds.initialize();
    const repo = <T extends object>(e: new () => T) => ds.getRepository(e);
    const trace = new TraceService(repo(DeliveryTaskEvent), repo(DeliveryTask), repo(User), repo(Parcel), ds.getRepository('ParcelGroupOrder') as never);
    incentives = new IncentivesService(repo(RiderEarning), repo(Setting), repo(HubOpsSettings), repo(Hub), repo(User), repo(AuditLog), trace, notifications as never, emitter as never);
    incentives.onModuleInit();
    payouts = new RiderPayoutsService(repo(RiderEarning), repo(RiderPayout), repo(User), incentives, notifications as never, emitter as never, undefined, pawapay as never);
    offline = new RiderPayoutsService(repo(RiderEarning), repo(RiderPayout), repo(User), incentives, notifications as never, emitter as never, undefined, null);
    hub = await ds.getRepository(Hub).save(ds.getRepository(Hub).create({ name: 'Entrepôt Kinshasa', city: 'Kinshasa', country: 'X', lat: -4.3, lng: 15.3, active: true }));
    rider = await mkRider('Awa');
    rider2 = await mkRider('Bako');
    notices.length = 0;
    adminNotices.length = 0;
    jest.clearAllMocks();
    pawapay.predictProvider.mockResolvedValue('AIRTEL_COD');
    pawapay.payout.mockResolvedValue(undefined);
    pawapay.check.mockResolvedValue({ found: true, final: false, succeeded: false });
  });
  afterEach(async () => ds.destroy());

  describe('the payout number', () => {
    it('accepts the forms people type, stores E.164 and masks it everywhere but for the rider and finance', async () => {
      for (const typed of ['0812345678', '+243 81 234 5678', '243812345678', '00243812345678', '812345678', '(081) 234-5678']) expect(normalizePhone(typed)).toBe('+243812345678');
      expect(maskPhone('+243812345678')).toBe('+243 81 ••• ••78');
      const view = await payouts.setOwn(rider.id, { phone: '081 234 5678' });
      expect(view).toMatchObject({ phone: '+243812345678', phoneMasked: '+243 81 ••• ••78', operator: 'AIRTEL_COD', operatorLabel: 'Airtel Money', predicts: true });
      const row = await ds.getRepository(User).findOneOrFail({ where: { id: rider.id } });
      expect(row).toMatchObject({ payoutPhone: '+243812345678', payoutOperator: 'AIRTEL_COD' });
      // encrypted at rest: the raw column is not the number
      const [raw] = await ds.query('SELECT payoutPhone FROM users WHERE id = ?', [rider.id]);
      expect(raw.payoutPhone).not.toContain('812345678');
    });

    it.each(['', 'abc', '12345', '+33 6 12 34 56 78', '0712345678', '+243 71 234 5678', '+243 8123 456789'].filter(Boolean))('refuses %p', async (bad) => {
      await expect(payouts.setOwn(rider.id, { phone: bad })).rejects.toThrow('Enter a valid DRC mobile number, like +243 81 234 5678.');
    });

    it('pawaPay predicts the network when it is connected; the chosen one is only the fallback', async () => {
      pawapay.predictProvider.mockResolvedValue('ORANGE_COD');
      expect(await payouts.setOwn(rider.id, { phone: '0852345678', operator: 'AIRTEL_COD' })).toMatchObject({ operator: 'ORANGE_COD' });
      pawapay.predictProvider.mockRejectedValue(new PawapayUnavailableError('down'));
      expect(await payouts.setOwn(rider.id, { phone: '0972345678', operator: 'AIRTEL_COD' })).toMatchObject({ operator: 'AIRTEL_COD' });
      await expect(payouts.setOwn(rider.id, { phone: '0822345678' })).rejects.toThrow('Choose the mobile-money network of this number.');
      pawapay.predictProvider.mockRejectedValue(new PawapayRejectedError('no', 'INVALID_PHONE_NUMBER'));
      await expect(payouts.setOwn(rider.id, { phone: '0822345678' })).rejects.toThrow('pawaPay could not tell the network of this number. Check the number.');
      await expect(payouts.setOwn(rider.id, { phone: '0822345678', operator: 'FAKE_COD' })).rejects.toThrow('Choose a valid mobile-money network.');
    });

    it('without pawaPay the network must be chosen', async () => {
      await expect(offline.setOwn(rider.id, { phone: '0812345678' })).rejects.toThrow('Choose the mobile-money network of this number.');
      expect(await offline.setOwn(rider.id, { phone: '0812345678', operator: 'VODACOM_MPESA_COD' })).toMatchObject({ operator: 'VODACOM_MPESA_COD', predicts: false });
    });

    it('every change is audited (masked) and the rider is told; an identical save changes and tells nothing', async () => {
      await payouts.setOwn(rider.id, { phone: '0812345678' });
      expect(await audits('rider.payout_account.updated')).toEqual(['Awa · +243 81 ••• ••78 (Airtel Money)']);
      expect(notices).toEqual([{ userId: rider.id, title: 'Payout number changed', body: 'Your payout number is now +243 81 ••• ••78 (Airtel Money).', type: 'earnings', extra: { view: 'profile' } }]);
      await payouts.setOwn(rider.id, { phone: '+243 81 234 5678' });
      expect(await audits('rider.payout_account.updated')).toHaveLength(1);
      expect(notices).toHaveLength(1);
      const done = await payouts.setFor(finance, { riderId: rider.id, phone: '0991112233' });
      expect(done).toMatchObject({ phone: '+243991112233' });
      expect(notices[1].body).toBe('Finance changed your payout number. It is now +243 99 ••• ••33 (Airtel Money).');
      expect(await audits('rider.payout_account.updated')).toEqual(['Awa · +243 81 ••• ••78 (Airtel Money)', 'Awa · +243 99 ••• ••33 (Airtel Money)']);
      expect((await ds.getRepository(AuditLog).find({ where: { action: 'rider.payout_account.updated' } })).every((a) => !(a.detail ?? '').includes('812345678') && !(a.detail ?? '').includes('991112233'))).toBe(true);
      await payouts.setFor(admin, { riderId: rider.id, phone: '' });
      expect(notices[2].body).toBe('Finance removed your payout number.');
      expect((await payouts.own(rider.id)).phone).toBeNull();
    });

    it('only finance reads another rider’s number in full or edits it; a manager, operations and everyone else are refused', async () => {
      await withNumber();
      expect(await payouts.of(finance, rider.id)).toMatchObject({ phone: '+243812345678', phoneFormatted: '+243 81 234 5678' });
      expect(await payouts.of(admin, rider.id)).toMatchObject({ phone: '+243812345678' });
      for (const v of [manager(), ops, { id: 'x', role: 'seller', name: 'S' }]) {
        await expect(payouts.of(v, rider.id)).rejects.toThrow("Only finance admins can see or change a rider's payout number.");
        await expect(payouts.setFor(v, { riderId: rider.id, phone: '0991112233' })).rejects.toThrow("Only finance admins can see or change a rider's payout number.");
      }
      await expect(payouts.of(finance, 'nobody')).rejects.toThrow('Rider not found.');
      await expect(payouts.setOwn(rider.id.replace(/./, 'x'), { phone: '0812345678' })).rejects.toThrow('Rider not found.');
    });

    it('the list carries the masked number only, for finance and for a warehouse manager alike', async () => {
      await withNumber();
      const base = { riders: [{ riderId: rider.id }, { riderId: rider2.id }] };
      for (const v of [finance, manager()]) {
        const out = await payouts.decorate(base, v);
        expect(out.riders[0]).toMatchObject({ hasPayoutAccount: true, payoutPhoneMasked: '+243 81 ••• ••78', payoutOperator: 'AIRTEL_COD', payoutOperatorLabel: 'Airtel Money' });
        expect('lastPayout' in out.riders[0]).toBe(v === finance); // a manager gets no payout state at all
        expect(out.riders[1]).toMatchObject({ hasPayoutAccount: false, payoutPhoneMasked: null });
        expect(JSON.stringify(out)).not.toContain('812345678');
      }
      expect(await payouts.decorate(base, finance)).toMatchObject({ mobileMoney: { connected: true, reason: null } });
      expect(await offline.decorate(base, finance)).toMatchObject({ mobileMoney: { connected: false, reason: NOT_CONNECTED } });
    });
  });

  describe('Pay by mobile money', () => {
    it('is refused with the exact text while pawaPay is not connected, and by hand still works', async () => {
      await withNumber();
      const l = await line();
      await expect(offline.payMobileMoney(finance, { riderId: rider.id })).rejects.toThrow('pawaPay is not connected. Pay by hand and mark the lines paid.');
      expect(await statuses(l.id)).toEqual(['approved']);
      expect(await incentives.markPaid(finance, { ids: [l.id], reference: 'CASH-1' })).toMatchObject({ updated: 1 });
      expect(await statuses(l.id)).toEqual(['paid']);
    });

    it('only finance may pay', async () => {
      await withNumber();
      await line();
      for (const v of [manager(), ops]) await expect(payouts.payMobileMoney(v, { riderId: rider.id })).rejects.toThrow("Only finance admins can see or change a rider's payout number.");
      expect(pawapay.payout).not.toHaveBeenCalled();
    });

    it('needs a payout number, approved lines, and a total above zero', async () => {
      await line();
      await expect(payouts.payMobileMoney(finance, { riderId: rider.id })).rejects.toThrow('This rider has no payout number.');
      await withNumber();
      await expect(payouts.payMobileMoney(finance, { riderId: rider2.id })).rejects.toThrow('This rider has no payout number.');
      await withNumber(rider2);
      await expect(payouts.payMobileMoney(finance, { riderId: rider2.id })).rejects.toThrow('There are no approved lines to pay for this rider.');
      const a = await line({ riderId: rider2.id, amountUsd: 1 });
      await line({ riderId: rider2.id, amountUsd: -1, parcels: -2, adjustsId: a.id, adjustReason: 'Delivery not received' });
      await expect(payouts.payMobileMoney(finance, { riderId: rider2.id })).rejects.toThrow('The approved lines add up to nothing');
      await expect(payouts.payMobileMoney(finance, { riderId: 'nobody' })).rejects.toThrow('Rider not found.');
      expect(pawapay.payout).not.toHaveBeenCalled();
    });

    it('sends the approved lines as ONE payout with an idempotent id, locks them as sending and tells nobody they are paid yet', async () => {
      await withNumber();
      const a = await line({ amountUsd: 1.5 });
      const b = await line({ amountUsd: 2.25 });
      const other = await line({ riderId: rider2.id, amountUsd: 9 });
      const pending = await line({ status: 'pending', amountUsd: 7 });
      const out = await payouts.payMobileMoney(finance, { riderId: rider.id });
      expect(out).toMatchObject({ riderId: rider.id, amountUsd: 3.75, lineCount: 2, status: 'sending', phoneMasked: '+243 81 ••• ••78', provider: 'AIRTEL_COD', operatorLabel: 'Airtel Money' });
      expect(JSON.stringify(out)).not.toContain('812345678');
      const [row] = await payoutRows();
      expect(row).toMatchObject({ id: out.id, providerRef: out.id, status: 'sending', phone: '+243812345678', createdBy: 'f1' });
      expect(JSON.parse(row.lineIds).sort()).toEqual([a.id, b.id].sort());
      // the pawaPay payout id IS the row id: a retry is a duplicate pawaPay ignores
      expect(pawapay.payout).toHaveBeenCalledTimes(1);
      expect(pawapay.payout).toHaveBeenCalledWith({ payoutId: out.id, amountUsd: 3.75, phone: '+243812345678', provider: 'AIRTEL_COD', reference: row.reference });
      expect(await statuses(a.id, b.id, other.id, pending.id)).toEqual(['sending', 'sending', 'approved', 'pending']);
      expect((await reload(a.id)).payoutId).toBe(out.id);
      expect(notices.filter((n) => n.title === 'Incentive paid')).toEqual([]);
      expect(await audits('rider.pay.mobile_money')).toEqual([`${row.reference} · 2 line(s) · $3.75`]);
    });

    it('pays only the lines of the period asked for; without one, every approved line', async () => {
      await withNumber();
      const thisWeek = await line();
      const lastWeek = await line({ periodStart: new Date('2026-11-15T23:00:00Z'), periodEnd: new Date('2026-11-22T23:00:00Z'), earnedAt: new Date('2026-11-18T10:00:00Z') });
      const out = await payouts.payMobileMoney(finance, { riderId: rider.id, periodStart: PERIOD });
      expect(out.lineCount).toBe(1);
      expect(await statuses(thisWeek.id, lastWeek.id)).toEqual(['sending', 'approved']);
      final();
      await payouts.reconcile(out.id);
      const all = await payouts.payMobileMoney(finance, { riderId: rider.id });
      expect(all.lineCount).toBe(1);
      await expect(payouts.payMobileMoney(finance, { riderId: rider.id, periodStart: 'not-a-date' })).rejects.toThrow('Choose a valid pay period.');
    });

    it('cannot pay twice: a second click, two at once, a hand "mark paid", an approve and a void all find nothing to touch', async () => {
      await withNumber();
      const l = await line();
      const [first, second] = await Promise.allSettled([payouts.payMobileMoney(finance, { riderId: rider.id }), payouts.payMobileMoney(admin, { riderId: rider.id })]);
      expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
      expect(pawapay.payout).toHaveBeenCalledTimes(1);
      await expect(payouts.payMobileMoney(finance, { riderId: rider.id })).rejects.toThrow('There are no approved lines to pay for this rider.');
      await expect(incentives.markPaid(finance, { ids: [l.id], reference: 'CASH-2' })).rejects.toThrow('Only approved lines can be marked paid.');
      await expect(incentives.markPaid(finance, { period: PERIOD, riderId: rider.id, reference: 'CASH-2' })).rejects.toThrow('Only approved lines can be marked paid.');
      await expect(incentives.approve(finance, { ids: [l.id] })).rejects.toThrow('There are no pending lines to approve.');
      await expect(incentives.voidLines(finance, { id: l.id, reason: 'oops, wrong' })).rejects.toThrow('Those lines are being paid by mobile money. Wait for the result.');
      expect(await statuses(l.id)).toEqual(['sending']);
      expect(await payoutRows()).toHaveLength(1);
    });

    it('a line that changed between reading and locking sends nothing and leaves everything as it was', async () => {
      await withNumber();
      const a = await line();
      const b = await line();
      const real = incentives.approvedLines.bind(incentives);
      jest.spyOn(incentives, 'approvedLines').mockImplementation(async (...args) => {
        const rows = await real(...args);
        await ds.getRepository(RiderEarning).update({ id: b.id }, { status: 'paid' }); // marked paid by hand in the meantime
        return rows;
      });
      await expect(payouts.payMobileMoney(finance, { riderId: rider.id })).rejects.toThrow('Some of these lines changed while the payout was being made.');
      expect(await statuses(a.id, b.id)).toEqual(['approved', 'paid']);
      expect(await payoutRows()).toHaveLength(0);
      expect(pawapay.payout).not.toHaveBeenCalled();
    });

    it('a refusal by pawaPay fails the payout at once: the lines are approved again with the reason, finance is told', async () => {
      await withNumber();
      const l = await line();
      pawapay.payout.mockRejectedValue(new PawapayRejectedError('Recipient is not reachable.', 'PAYER_NOT_FOUND'));
      await expect(payouts.payMobileMoney(finance, { riderId: rider.id })).rejects.toThrow('pawaPay refused the payout: Recipient is not reachable.');
      expect(await statuses(l.id)).toEqual(['approved']);
      expect(await reload(l.id)).toMatchObject({ payoutId: null, payoutNote: 'Recipient is not reachable.' });
      expect((await payoutRows())[0]).toMatchObject({ status: 'failed', failureReason: 'Recipient is not reachable.' });
      expect(adminNotices).toEqual([expect.objectContaining({ title: 'Rider payout failed', body: expect.stringMatching(/^RP-\d+ · Awa: Recipient is not reachable\. The lines are back to approved\.$/), audience: 'finance' })]);
      // and they can be paid again, as a NEW payout
      pawapay.payout.mockResolvedValue(undefined);
      expect(await payouts.payMobileMoney(finance, { riderId: rider.id })).toMatchObject({ status: 'sending' });
      expect((await payoutRows()).map((p) => p.status)).toEqual(['failed', 'sending']);
    });

    it('no answer from pawaPay leaves it sending (it may exist); the status check settles it', async () => {
      await withNumber();
      const l = await line();
      pawapay.payout.mockRejectedValue(new PawapayUnavailableError('pawaPay unreachable'));
      const out = await payouts.payMobileMoney(finance, { riderId: rider.id });
      expect(out.status).toBe('sending');
      expect(await statuses(l.id)).toEqual(['sending']);
      await payouts.sweep(); // still processing
      expect(await statuses(l.id)).toEqual(['sending']);
      final();
      await payouts.sweep();
      expect(await statuses(l.id)).toEqual(['paid']);
    });
  });

  describe('settling', () => {
    const sent = async (amounts: number[] = [1, 2]) => {
      await withNumber();
      const ls: RiderEarning[] = [];
      for (const a of amounts) ls.push(await line({ amountUsd: a }));
      const out = await payouts.payMobileMoney(finance, { riderId: rider.id });
      return { ls, out };
    };

    it('the callback of a completed payout marks the lines paid with the receipt, tells the rider, audits, and is idempotent', async () => {
      const { ls, out } = await sent();
      final();
      await payouts.reconcile(out.id);
      expect(await statuses(...ls.map((l) => l.id))).toEqual(['paid', 'paid']);
      expect(await reload(ls[0].id)).toMatchObject({ paidRef: 'MP-RCPT-9', paidById: 'f1', payoutId: out.id });
      expect((await reload(ls[0].id)).paidAt).toBeInstanceOf(Date);
      expect((await payoutRows())[0]).toMatchObject({ status: 'paid', receiptRef: 'MP-RCPT-9' });
      expect(notices.filter((n) => n.title === 'Incentive paid')).toEqual([
        expect.objectContaining({ userId: rider.id, body: '$3.00 was sent to your mobile-money number +243 81 ••• ••78. Reference MP-RCPT-9.' }),
      ]);
      expect(await audits('rider.pay.paid')).toEqual(['2 line(s) · $3.00 · ref MP-RCPT-9']);
      expect(emitter.toUser).toHaveBeenCalledWith(rider.id, 'earnings:updated', { reason: 'paid' });
      await payouts.reconcile(out.id); // a repeated callback
      await payouts.sweep();
      expect(notices.filter((n) => n.title === 'Incentive paid')).toHaveLength(1);
      expect(await audits('rider.pay.paid')).toHaveLength(1);
      // paid is final: it cannot be marked paid, approved or paid again
      await expect(payouts.payMobileMoney(finance, { riderId: rider.id })).rejects.toThrow('There are no approved lines');
    });

    it('a failed payout puts the lines back to approved with pawaPay’s reason, tells finance once, and a late success cannot pay it', async () => {
      const { ls, out } = await sent();
      final({ succeeded: false, failureMessage: 'The recipient has insufficient limits.', providerTransactionId: undefined });
      await payouts.reconcile(out.id);
      await payouts.reconcile(out.id);
      expect(await statuses(...ls.map((l) => l.id))).toEqual(['approved', 'approved']);
      expect(await reload(ls[1].id)).toMatchObject({ payoutId: null, payoutNote: 'The recipient has insufficient limits.', paidRef: null });
      expect((await payoutRows())[0]).toMatchObject({ status: 'failed', failureReason: 'The recipient has insufficient limits.' });
      expect(adminNotices).toHaveLength(1);
      expect(adminNotices[0]).toMatchObject({ title: 'Rider payout failed', audience: 'finance' });
      expect(notices.filter((n) => n.title === 'Incentive paid')).toEqual([]);
      expect(await audits('rider.pay.failed')).toHaveLength(1);
      final(); // pawaPay now says COMPLETED for an id we already failed: nothing moves
      await payouts.reconcile(out.id);
      expect(await statuses(...ls.map((l) => l.id))).toEqual(['approved', 'approved']);
    });

    it('a payout that is still processing stays sending; an unknown id or an unreachable pawaPay changes nothing', async () => {
      const { ls, out } = await sent();
      await payouts.reconcile(out.id);
      await payouts.reconcile('unknown-id');
      pawapay.check.mockRejectedValueOnce(new PawapayUnavailableError('down'));
      await payouts.reconcile(out.id);
      pawapay.check.mockResolvedValueOnce({ found: false, final: false, succeeded: false });
      await payouts.reconcile(out.id);
      expect(await statuses(...ls.map((l) => l.id))).toEqual(['sending', 'sending']);
    });

    it('the job sends again a payout left requested by a stopped process (same id) and settles it', async () => {
      await withNumber();
      const l = await line();
      const row = await ds.getRepository(RiderPayout).save(
        ds.getRepository(RiderPayout).create({ riderId: rider.id, reference: 'RP-1', amountUsd: 1, lineIds: JSON.stringify([l.id]), lineCount: 1, phone: '+243812345678', provider: 'AIRTEL_COD', status: 'requested', createdBy: 'f1' }),
      );
      await ds.getRepository(RiderEarning).update({ id: l.id }, { status: 'sending', payoutId: row.id });
      await ds.query('UPDATE rider_payouts SET updatedAt = ? WHERE id = ?', ['2026-01-01 00:00:00', row.id]);
      final();
      await payouts.sweep();
      expect(pawapay.payout).toHaveBeenCalledWith(expect.objectContaining({ payoutId: row.id }));
      expect(await statuses(l.id)).toEqual(['paid']);
    });

    it('the payout history is finance’s, newest first, with masked numbers', async () => {
      const { out } = await sent();
      final();
      await payouts.reconcile(out.id);
      const hist = await payouts.history(finance, { riderId: rider.id });
      expect(hist.payouts).toHaveLength(1);
      expect(hist.payouts[0]).toMatchObject({ id: out.id, riderName: 'Awa', status: 'paid', amountUsd: 3, phoneMasked: '+243 81 ••• ••78', receiptRef: 'MP-RCPT-9' });
      expect(JSON.stringify(hist)).not.toContain('812345678');
      await expect(payouts.history(manager(), {})).rejects.toThrow("Only finance admins can see or change a rider's payout number.");
      const decorated = await payouts.decorate({ riders: [{ riderId: rider.id }] }, finance);
      expect((decorated.riders[0] as unknown as { lastPayout: object }).lastPayout).toMatchObject({ status: 'paid', amountUsd: 3 });
    });
  });

  describe('clawback of a reversed delivery', () => {
    const reverse = async (taskId: string, o: { reversal?: boolean; reason?: string; at?: Date } = {}) => {
      const n = ++seq;
      const saved = await ds.getRepository(DeliveryTaskEvent).save(
        ds.getRepository(DeliveryTaskEvent).create({
          taskId,
          orderId: `order-${n}`,
          orderReference: 'KOM-9',
          kind: 'delivery',
          type: 'voided',
          riderId: rider.id,
          actorId: 'a0',
          actorRole: 'admin',
          hubId: hub.id,
          parcelCount: 1,
          parcelIds: null,
          meta: o.reversal === false ? null : JSON.stringify({ reversal: true }),
          reason: o.reason ?? 'Delivery not received (dispute DSP-1)',
          at: o.at ?? new Date(),
        }),
      );
      await incentives.onEvent(saved);
      return saved;
    };
    const adjustments = () => ds.getRepository(RiderEarning).find({ where: {}, order: { createdAt: 'ASC' } }).then((all) => all.filter((l) => l.adjustsId));

    it('a pending or approved credit is voided with the reason, by the system', async () => {
      const p = await line({ status: 'pending', taskId: 't-p' });
      const a = await line({ status: 'approved', taskId: 't-a' });
      await reverse('t-p');
      await reverse('t-a');
      for (const l of [p, a]) expect(await reload(l.id)).toMatchObject({ status: 'voided', voidReason: 'Delivery not received (dispute DSP-1)', voidedById: 'system' });
      expect(await adjustments()).toEqual([]);
      expect(notices.filter((n) => n.title === 'Incentive cancelled')).toHaveLength(2);
    });

    it('a PAID credit becomes a negative adjustment line: same basis, pending, the current period, linked to the original, which stays paid', async () => {
      const paid = await line({ status: 'paid', taskId: 't-1', amountUsd: 1.5, parcels: 3, rateUsd: 0.5, paidRef: 'MP-1', paidAt: new Date('2026-11-27T10:00:00Z') });
      const when = new Date('2026-12-02T09:00:00Z'); // the week after
      await reverse('t-1', { at: when });
      expect(await reload(paid.id)).toMatchObject({ status: 'paid', paidRef: 'MP-1' });
      const [adj] = await adjustments();
      expect(adj).toMatchObject({ riderId: rider.id, taskId: 't-1', basis: 'delivery', kind: 'delivery', parcels: -3, amountUsd: -1.5, rateUsd: 0.5, status: 'pending', adjustsId: paid.id, adjustReason: 'Delivery not received (dispute DSP-1)', orderReference: paid.orderReference });
      expect(adj.periodStart.getTime()).toBeGreaterThan(paid.periodStart.getTime()); // not the week of the original
      expect(adj.periodStart.getTime()).toBeLessThanOrEqual(when.getTime());
      expect(adj.periodEnd.getTime()).toBeGreaterThan(when.getTime());
      expect(notices.find((n) => n.title === 'Incentive adjusted')?.body).toBe('$1.50 will be deducted from your next payment: the delivery of KOM-1 was reversed.'.replace('KOM-1', paid.orderReference));
      expect(await audits('rider.earning.adjusted')).toHaveLength(1);
    });

    it('an express leg reversed takes back BOTH its pickup and its delivery credit, each by its own rule', async () => {
      const del = await line({ status: 'paid', taskId: 't-x', kind: 'express', basis: 'delivery', amountUsd: 1 });
      const pick = await line({ status: 'approved', taskId: 't-x', kind: 'express', basis: 'pickup', amountUsd: 0.5, traceEventId: del.traceEventId });
      await reverse('t-x');
      expect((await reload(pick.id)).status).toBe('voided');
      const adj = await adjustments();
      expect(adj.map((a) => [a.basis, a.amountUsd])).toEqual([['delivery', -1]]);
    });

    it('is idempotent: a replayed decision, a second ledger row, adds no second adjustment and no second void', async () => {
      const paid = await line({ status: 'paid', taskId: 't-1' });
      await reverse('t-1');
      await reverse('t-1');
      expect(await adjustments()).toHaveLength(1);
      expect((await reload(paid.id)).status).toBe('paid');
    });

    it('an ordinary void (an order cancelled before the delivery) leaves a paid line alone and never makes an adjustment', async () => {
      const paid = await line({ status: 'paid', taskId: 't-1' });
      const open = await line({ status: 'approved', taskId: 't-1', basis: 'pickup', traceEventId: 'ev-other' });
      await reverse('t-1', { reversal: false, reason: 'Order cancelled' });
      expect((await reload(paid.id)).status).toBe('paid');
      expect((await reload(open.id)).status).toBe('voided');
      expect(await adjustments()).toEqual([]);
      expect(notices.filter((n) => /Incentive (cancelled|adjusted)/.test(n.title))).toEqual([]);
    });

    it('a reversal while the money is in flight adjusts the sending line; if the payout then fails both cancel out, if it succeeds the adjustment stays to be deducted', async () => {
      await withNumber();
      const l = await line({ taskId: 't-1', amountUsd: 2 });
      const keep = await line({ taskId: 't-2', amountUsd: 1 });
      const out = await payouts.payMobileMoney(finance, { riderId: rider.id });
      await reverse('t-1');
      const [adj] = await adjustments();
      expect(adj).toMatchObject({ adjustsId: l.id, amountUsd: -2, status: 'pending' });
      final({ succeeded: false, failureMessage: 'Declined' });
      await payouts.reconcile(out.id);
      expect(await reload(l.id)).toMatchObject({ status: 'voided', voidReason: 'Delivery not received (dispute DSP-1)' });
      expect(await reload(adj.id)).toMatchObject({ status: 'voided' });
      expect(await reload(keep.id)).toMatchObject({ status: 'approved', payoutNote: 'Declined' });

      // the other way: the payout succeeds, the clawback stays pending for the next payment
      const l2 = await line({ taskId: 't-3', amountUsd: 2 });
      const out2 = await payouts.payMobileMoney(finance, { riderId: rider.id });
      await reverse('t-3');
      final();
      await payouts.reconcile(out2.id);
      expect((await reload(l2.id)).status).toBe('paid');
      const adj2 = (await adjustments()).find((a) => a.adjustsId === l2.id)!;
      expect(adj2.status).toBe('pending');
    });

    it('the adjustment nets against the next payout: approve it with the new lines and pay the net', async () => {
      await withNumber();
      const paid = await line({ status: 'paid', taskId: 't-1', amountUsd: 1 });
      // pinned inside PERIOD: the adjustment's period follows the reversal time, and the totals below read PERIOD
      await reverse('t-1', { at: new Date('2026-11-26T09:00:00Z') });
      const fresh = await line({ amountUsd: 3 });
      const [adj] = await adjustments();
      await incentives.approve(finance, { ids: [adj.id] });
      const out = await payouts.payMobileMoney(finance, { riderId: rider.id });
      expect(out.amountUsd).toBe(2);
      expect(await statuses(fresh.id, adj.id, paid.id)).toEqual(['sending', 'sending', 'paid']);
      final();
      await payouts.reconcile(out.id);
      expect(await statuses(fresh.id, adj.id)).toEqual(['paid', 'paid']);
      // the rider's totals now net out: earned 3 - 1 + 1 (the reversed original) ... the original is paid, the adjustment paid
      const view = await incentives.forRider(rider.id, { period: PERIOD }, new Date('2026-11-26T10:00:00Z'));
      expect(view.periodTotals.paidUsd).toBe(3);
    });

    it('the rider sees the adjustment as its own line in the period it was made, with the link and reason', async () => {
      const paid = await line({ status: 'paid', taskId: 't-1' });
      await reverse('t-1', { at: new Date('2026-12-02T09:00:00Z') });
      const view = await incentives.forRider(rider.id, { period: '2026-11-30' }, new Date('2026-12-02T10:00:00Z'));
      expect(view.lines).toHaveLength(1);
      expect(view.lines[0]).toMatchObject({ adjustsId: paid.id, amountUsd: -1, parcels: -2, status: 'pending', adjustReason: 'Delivery not received (dispute DSP-1)' });
      expect(view.periodTotals).toMatchObject({ amountUsd: -1, pendingUsd: -1, parcels: -2 });
    });
  });
});
