/* Rider payouts by mobile money and the clawback of a reversed delivery, end to end on a RUNNING API seeded with `npm run seed`
 * (throw-away database), against a FAKE pawaPay that this script serves itself. Never the real pawaPay.
 *
 *   # the API must know the fake:  MM_PROVIDER=pawapay PAWAPAY_API_TOKEN=fake PAWAPAY_BASE_URL=http://127.0.0.1:3094 PAWAPAY_VERIFY_SIGNATURES=false
 *   API_URL=http://localhost:3093 FAKE_PAWAPAY_PORT=3094 node test/rider-payouts-smoke.cjs
 *
 * Without those variables on the API (pawaPay not connected) only the "not connected" part runs: the payout is refused with the
 * exact text and "mark paid" by hand still works.
 *
 * Scenarios: (1) the rider's payout number: validation, the network predicted by the fake pawaPay, the audit, the notice, the mask
 * (finance reads it in full, a warehouse manager never). (2) Finance pays a rider's approved lines: one payout, lines `sending` (the
 * rider sees "sending"), a second click / a hand "mark paid" / a void find nothing to touch; the fake's callback settles it: lines
 * `paid` with the receipt, the rider is told. (3) A failed payout puts the lines back to approved with the reason and finance is
 * told; paying again works. (4) Clawback: a "not received" dispute decided for the customer voids a pending credit and, once paid,
 * writes a negative adjustment line; a damaged-goods refund and a return after delivery keep the rider's pay. It switches the
 * incentive settings on for itself and puts them back.
 */
const http = require('http');
const { io } = require('socket.io-client');
const { kyc } = require('./kyc.cjs');
const { tasksOf, withScans } = require('./journey.cjs');
const API = process.env.API_URL ?? 'http://localhost:3093';
const FAKE_PORT = Number(process.env.FAKE_PAWAPAY_PORT ?? 3094);
const PW = 'Somba@2026';
const tag = Date.now().toString().slice(-8);

let pass = 0;
const fails = [];
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fails.push(name); console.log(`  ❌ ${name} ${extra}`); }
};
const section = (t) => console.log(`\n— ${t}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rest = async (path, body, token) => {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch {}
    if (res.status === 429 && attempt < 6) { await sleep(15000); continue; }
    return { status: res.status, json };
  }
};
const connect = (token) => new Promise((resolve, reject) => {
  const s = io(API, { auth: token ? { token } : {}, transports: ['websocket'] });
  s.on('ready', () => resolve(s));
  s.on('connect_error', reject);
  setTimeout(() => reject(new Error('socket timeout')), 8000);
});
const raw = async (s, ev, b = {}) => {
  for (let attempt = 0; ; attempt++) {
    const res = await new Promise((r) => s.emit(ev, b, r));
    if (res?.ok === false && /Too many requests/.test(res.error ?? '') && attempt < 5) { await sleep(1100); continue; }
    return res;
  }
};
const req = withScans(raw);
const until = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(150); } return null; };
const login = async (email, pw = PW) => {
  const r = await rest('/api/v1/auth/login', { email, password: pw });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status}`);
  const sock = await connect(r.json.accessToken);
  const heard = [];
  for (const ev of ['settings:updated', 'notification:new', 'earnings:updated', 'payoutAccount:updated', 'riderPay:updated']) sock.on(ev, (p) => heard.push({ ev, p }));
  return { token: r.json.accessToken, user: r.json.user, sock, heard };
};
const register = async (label, role = 'customer') => {
  const r = await rest('/api/v1/auth/register', { email: `${label}${tag}@pay.test`, password: 'Pay-Pass-2026', name: `${label} user`, role });
  if (r.status !== 201) throw new Error(`register ${label}: ${r.status} ${JSON.stringify(r.json)}`);
  return { token: r.json.accessToken, user: r.json.user, sock: await connect(r.json.accessToken) };
};
const SELLER_PIN = { lat: -4.3031, lng: 15.3033 };
const KALAMU = { commune: 'Kalamu', pin: { lat: -4.3366, lng: 15.3175 } };
const addr = (p) => JSON.stringify({ line1: '1 Test Street', city: 'Kinshasa', phone: '+243 811 111 111', commune: p.commune, geo: p.pin });

/** A fake pawaPay: predicts the network by prefix, records payouts, and answers status checks as the script decides. */
function fakePawapay() {
  const payouts = new Map(); // id -> { body, status: 'PROCESSING' | 'COMPLETED' | 'FAILED', reason }
  let mode = 'accept'; // accept | reject | down
  const server = http.createServer((rq, rs) => {
    let data = '';
    rq.on('data', (c) => (data += c));
    rq.on('end', () => {
      const send = (code, json) => { rs.writeHead(code, { 'content-type': 'application/json' }); rs.end(JSON.stringify(json)); };
      const body = data ? JSON.parse(data) : {};
      if (rq.method === 'POST' && rq.url === '/v2/predict-provider') {
        const d = String(body.phoneNumber ?? '');
        const p = /^243(81|82|83)/.test(d) ? 'VODACOM_MPESA_COD' : /^243(84|85|89)/.test(d) ? 'ORANGE_COD' : /^243(97|98|99)/.test(d) ? 'AIRTEL_COD' : null;
        return p ? send(200, { provider: p, country: 'COD', phoneNumber: d }) : send(400, { failureReason: { failureCode: 'INVALID_PHONE_NUMBER' } });
      }
      if (rq.method === 'POST' && rq.url === '/v2/payouts') {
        if (mode === 'down') return send(503, {});
        if (mode === 'reject') return send(200, { status: 'REJECTED', failureReason: { failureCode: 'PAYER_NOT_FOUND', failureMessage: 'The recipient could not be found.' } });
        if (payouts.has(body.payoutId)) return send(200, { status: 'DUPLICATE_IGNORED', payoutId: body.payoutId });
        payouts.set(body.payoutId, { body, status: 'PROCESSING', reason: null, calls: 1 });
        return send(200, { status: 'ACCEPTED', payoutId: body.payoutId });
      }
      const m = /^\/v2\/payouts\/([^/]+)$/.exec(rq.url ?? '');
      if (rq.method === 'GET' && m) {
        const p = payouts.get(decodeURIComponent(m[1]));
        if (!p) return send(200, { status: 'NOT_FOUND' });
        return send(200, { status: 'FOUND', data: { payoutId: m[1], status: p.status, amount: p.body.amount, currency: p.body.currency, providerTransactionId: p.status === 'COMPLETED' ? `FAKE-RCPT-${payouts.size}` : undefined, failureReason: p.status === 'FAILED' ? { failureCode: 'OTHER', failureMessage: p.reason } : undefined } });
      }
      send(404, {});
    });
  });
  return {
    start: () => new Promise((r) => server.listen(FAKE_PORT, '127.0.0.1', r)),
    stop: () => new Promise((r) => server.close(r)),
    payouts,
    setMode: (m) => (mode = m),
    finish: (id, status, reason = null) => { const p = payouts.get(id); p.status = status; p.reason = reason; },
  };
}
/** What pawaPay itself would POST to our callback URL (unsigned: the API under test has signatures off). */
const callback = (payoutId, status) => fetch(`${API}/api/v1/payments/webhook/pawapay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payoutId, status }) }).then((r) => r.status);

(async () => {
  const fake = fakePawapay();
  await fake.start();
  const admin = await login('admin@somba.app');
  const finance = await login('finance@somba.app');
  const manager = await login('warehouse@somba.app'); // Entrepôt Kinshasa, manager
  const operator = await login('operator@somba.app');
  const rider = await login('rider@somba.app');
  const KEYS = ['productModeration', 'requireDeliveryCode', 'requireVerifiedForCheckout', 'expressDeliveryEnabled', 'requireParcelScan', 'riderIncentivesEnabled', 'riderRatePickupUsd', 'riderRateDeliveryUsd'];
  const was = Object.fromEntries(await Promise.all(KEYS.map(async (k) => [k, (await raw(admin.sock, 'settings:get')).data?.[k]])));
  const set = (key, value, who = admin) => raw(who.sock, 'settings:set', { key, value: String(value) });
  for (const [k, v] of Object.entries({ productModeration: 'false', requireDeliveryCode: 'true', requireVerifiedForCheckout: 'false', expressDeliveryEnabled: 'false', requireParcelScan: 'true' })) await set(k, v);
  const restore = async () => {
    for (const [k, v] of Object.entries(was)) if (v !== undefined && v !== null) await set(k, v);
    if (was.riderIncentivesEnabled === undefined) await set('riderIncentivesEnabled', 'false');
    await raw(rider.sock, 'rider:payoutAccount:set', { phone: '' });
  };

  try {
    const pay = (who, body = {}) => raw(who.sock, 'riderPay:list', body);
    const connected = (await pay(finance)).data?.mobileMoney?.connected === true;
    const riderRow = async (who = finance) => ((await pay(who)).data?.riders ?? []).find((r) => r.riderId === rider.user.id);
    const mine = async () => (await raw(rider.sock, 'rider:earnings', { limit: 100 })).data;
    const lineOf = async (id) => (await raw(finance.sock, 'riderPay:list', { riderId: rider.user.id, limit: 200 })).data?.lines.find((l) => l.id === id);
    const periodKey = (await pay(finance)).data?.period?.key;

    await set('riderRatePickupUsd', '0.25', finance);
    await set('riderRateDeliveryUsd', '0.5', finance);
    await set('riderIncentivesEnabled', 'true');

    const shop = await (async () => {
      const u = await register('pshop', 'seller');
      const store = (await raw(u.sock, 'sellers:register', kyc(`Payout Store ${tag}`))).data;
      await raw(admin.sock, 'sellers:setStatus', { id: store.id, status: 'approved' });
      await raw(u.sock, 'sellers:update', { pickupAddress: '14 Avenue du Commerce, Gombe', pickupLat: SELLER_PIN.lat, pickupLng: SELLER_PIN.lng });
      return { ...u, store };
    })();
    const prod = (await raw(shop.sock, 'products:create', { name: `Payout lamp ${tag}`, price: 20, category: 'Electronics', stock: 200 })).data;
    const cust = await register('pbuyer');
    const place = async () => {
      const r = await raw(cust.sock, 'orders:create', { items: [{ productId: prod.id, qty: 1 }], paymentMethod: 'stripe_card', shippingAddress: addr(KALAMU) });
      if (!r.ok) throw new Error(`orders:create: ${r.error}`);
      return r.data;
    };
    const live = async (orderId, kind) => (await tasksOf(admin, orderId)).filter((t) => t.kind === kind && t.status !== 'failed');
    const assign = async (taskId, who = admin) => { const a = await raw(who.sock, 'logistics:assign', { taskId, riderId: rider.user.id }); if (!a.ok) throw new Error(`assign: ${a.error}`); return a; };
    const move = (taskId, status, extra = {}) => req(rider.sock, 'delivery:updateStatus', { taskId, status, ...extra });
    /** A full delivered order (one box): both credits (pickup + delivery) are pending lines afterwards. */
    const journey = async () => {
      const o = await place();
      const pickup = await until(async () => (await live(o.id, 'pickup'))[0]);
      if (!pickup) throw new Error('no pickup leg');
      const ready = await raw(shop.sock, 'orders:sellerReady', { orderId: o.id, boxCount: 1 });
      if (!ready.ok) throw new Error(`sellerReady: ${ready.error}`);
      await assign(pickup.id);
      await move(pickup.id, 'picked_up');
      await req(operator.sock, 'logistics:scanIn', { taskId: pickup.id });
      const delivery = await until(async () => (await live(o.id, 'delivery'))[0]);
      if (!delivery) throw new Error('no delivery leg');
      await assign(delivery.id, manager);
      await move(delivery.id, 'picked_up');
      await move(delivery.id, 'in_transit');
      const code = (await raw(cust.sock, 'orders:deliveryCode', { orderId: o.id })).data?.code;
      const handed = await move(delivery.id, 'delivered', { code });
      if (!handed.ok) throw new Error(`delivered: ${handed.error}`);
      await sleep(400);
      return o;
    };
    const linesOf = async (o) => (await mine()).lines.filter((l) => l.orderReference === o.reference);
    const approveAll = async (lines) => raw(finance.sock, 'riderPay:approve', { ids: lines.map((l) => l.id) });

    if (!connected) {
      section('pawaPay is NOT connected on this API: the payout is refused with the exact text, by hand still works');
      const o = await journey();
      const ls = await linesOf(o);
      ok(ls.length === 2, 'a delivered order earned its two lines', `${ls.length}`);
      await approveAll(ls);
      await raw(rider.sock, 'rider:payoutAccount:set', { phone: '0812345678', operator: 'VODACOM_MPESA_COD' });
      const r = await raw(finance.sock, 'riderPay:payMobileMoney', { riderId: rider.user.id });
      ok(!r.ok && r.error === 'pawaPay is not connected. Pay by hand and mark the lines paid.', 'refused: "pawaPay is not connected. Pay by hand and mark the lines paid."', r.error ?? 'was accepted');
      const l = (await pay(finance)).data;
      ok(l.mobileMoney?.connected === false && l.mobileMoney?.reason === 'pawaPay is not connected. Pay by hand and mark the lines paid.', 'riderPay:list says so too (the web button is disabled with this text)', JSON.stringify(l.mobileMoney));
      const paid = await raw(finance.sock, 'riderPay:markPaid', { ids: ls.map((x) => x.id), reference: `CASH-${tag}` });
      ok(paid.ok && paid.data.updated === 2, 'marking the lines paid by hand still works', paid.error ?? '');
      console.log(`\n${pass} passed, ${fails.length} failed (pawaPay not connected: the connected scenarios did not run)`);
      process.exitCode = fails.length ? 1 : 0;
      setTimeout(() => process.exit(), 200);
      return;
    }

    // ── 1. The payout number ─────────────────────────────────────────────────────────────────────────────────────────
    section('The rider sets a payout number: validated, the network predicted, audited, told, masked');
    const none = await raw(rider.sock, 'rider:payoutAccount:get');
    ok(none.ok && none.data.phone === null && none.data.predicts === true && none.data.operators.length >= 3, 'no number yet; pawaPay predicts the network; the networks to choose from are listed', JSON.stringify(none.data));
    for (const bad of ['abc', '12345', '+33 6 12 34 56 78', '+243 71 234 5678']) {
      const r = await raw(rider.sock, 'rider:payoutAccount:set', { phone: bad });
      ok(!r.ok && r.error === 'Enter a valid DRC mobile number, like +243 81 234 5678.', `"${bad}" is refused`, r.error ?? 'accepted');
    }
    rider.heard.length = 0;
    const set1 = await raw(rider.sock, 'rider:payoutAccount:set', { phone: '081 234 5678', operator: 'AIRTEL_COD' });
    ok(set1.ok && set1.data.phone === '+243812345678' && set1.data.operator === 'VODACOM_MPESA_COD' && set1.data.phoneMasked === '+243 81 ••• ••78', 'stored as E.164; pawaPay\'s prediction (Vodacom) wins over the choice (Airtel)', JSON.stringify(set1.data ?? set1.error));
    const notice = await until(async () => rider.heard.find((h) => h.ev === 'notification:new' && h.p.title === 'Payout number changed'));
    ok(!!notice && /\+243 81 ••• ••78/.test(notice.p.body) && !/812345678/.test(notice.p.body), 'the rider is told (number masked)', notice?.p?.body ?? '');
    const audit = (await raw(admin.sock, 'audit:list', { action: 'rider.payout_account.updated' })).data ?? [];
    ok(audit.length >= 1 && /\+243 81 ••• ••78/.test(audit[0].detail) && !/812345678/.test(audit[0].detail), 'audited, number masked', audit[0]?.detail ?? '');
    const same = await raw(rider.sock, 'rider:payoutAccount:set', { phone: '+243 81 234 5678' });
    await sleep(300);
    ok(same.ok && ((await raw(admin.sock, 'audit:list', { action: 'rider.payout_account.updated' })).data ?? []).length === audit.length, 'saving the same number again changes and audits nothing');
    const fRow = await riderRow(finance);
    ok(fRow === undefined || (fRow.payoutPhoneMasked === '+243 81 ••• ••78' && !JSON.stringify(fRow).includes('812345678')), 'the finance list shows the number masked', JSON.stringify(fRow));
    ok(!(await raw(manager.sock, 'riderPay:payoutAccount', { riderId: rider.user.id })).ok && !(await raw(manager.sock, 'riderPay:setPayoutAccount', { riderId: rider.user.id, phone: '0991234567' })).ok, 'a warehouse manager can neither read nor set it');
    ok(!(await raw(cust.sock, 'riderPay:payoutAccount', { riderId: rider.user.id })).ok && !(await raw(cust.sock, 'rider:payoutAccount:get')).ok, 'a customer cannot either, nor use the rider events');
    const full = await raw(finance.sock, 'riderPay:payoutAccount', { riderId: rider.user.id });
    ok(full.ok && full.data.phone === '+243812345678', 'finance reads it in full (to edit it)');
    const edit = await raw(finance.sock, 'riderPay:setPayoutAccount', { riderId: rider.user.id, phone: '0852345678' });
    ok(edit.ok && edit.data.operator === 'ORANGE_COD', 'finance edits it (network predicted again)');
    const told = await until(async () => rider.heard.find((h) => h.ev === 'notification:new' && /Finance changed your payout number/.test(h.p.body)));
    ok(!!told, 'the rider is told that finance changed it', told?.p?.body ?? '');
    ok((await raw(rider.sock, 'rider:payoutAccount:set', { phone: '0812345678' })).ok, 'the rider puts their own number back');

    // ── 2. Pay ───────────────────────────────────────────────────────────────────────────────────────────────────────
    section('Finance pays the approved lines by mobile money: one payout, locked lines, double payment impossible');
    const A = await journey();
    const aLines = await linesOf(A);
    ok(aLines.length === 2 && aLines.every((l) => l.status === 'pending'), 'order A earned a pickup and a delivery line (pending)');
    const early = await raw(finance.sock, 'riderPay:payMobileMoney', { riderId: rider.user.id });
    ok(!early.ok && /no approved lines/.test(early.error ?? ''), 'nothing approved yet: nothing to pay', early.error ?? '');
    ok((await approveAll(aLines)).ok, 'finance approves them');
    const asManager = await raw(manager.sock, 'riderPay:payMobileMoney', { riderId: rider.user.id });
    ok(!asManager.ok, 'a warehouse manager cannot pay', asManager.error ?? '');
    rider.heard.length = 0;
    const [p1, p2] = await Promise.all([raw(finance.sock, 'riderPay:payMobileMoney', { riderId: rider.user.id, periodStart: periodKey }), raw(admin.sock, 'riderPay:payMobileMoney', { riderId: rider.user.id, periodStart: periodKey })]);
    ok([p1.ok, p2.ok].filter(Boolean).length === 1, 'two clicks at once: exactly one payout is made', JSON.stringify([p1.error, p2.error]));
    const payout = (p1.ok ? p1 : p2).data;
    ok(payout.status === 'sending' && payout.lineCount === 2 && payout.amountUsd === 0.75 && payout.phoneMasked === '+243 81 ••• ••78' && !JSON.stringify(payout).includes('812345678'), 'the payout is sending: 2 lines, $0.75, the number masked', JSON.stringify(payout));
    ok(fake.payouts.size === 1 && fake.payouts.has(payout.id), 'pawaPay got ONE payout, whose id is the payout id (idempotent)', `${fake.payouts.size}`);
    const sent = fake.payouts.get(payout.id)?.body;
    ok(sent?.amount === '0.75' && sent?.recipient?.accountDetails?.phoneNumber === '243812345678' && sent?.recipient?.accountDetails?.provider === 'VODACOM_MPESA_COD', 'for $0.75 to the rider\'s number on their network', JSON.stringify(sent));
    const sendingView = await mine();
    ok(aLines.every((l) => sendingView.lines.find((x) => x.id === l.id)?.status === 'sending') && sendingView.periodTotals.sendingUsd === 0.75, 'the rider sees the lines as "sending"', JSON.stringify(sendingView.periodTotals));
    const again = await raw(finance.sock, 'riderPay:payMobileMoney', { riderId: rider.user.id });
    ok(!again.ok, 'a third click finds nothing approved to pay', again.error ?? '');
    const hand = await raw(finance.sock, 'riderPay:markPaid', { ids: aLines.map((l) => l.id), reference: 'CASH-DOUBLE' });
    ok(!hand.ok, '"mark paid" by hand is refused while it is being sent', hand.error ?? '');
    const voided = await raw(finance.sock, 'riderPay:void', { ids: aLines.map((l) => l.id), reason: 'try to void' });
    ok(!voided.ok && /mobile money/.test(voided.error ?? ''), 'so is a void', voided.error ?? '');
    ok(!(await raw(finance.sock, 'riderPay:approve', { ids: aLines.map((l) => l.id) })).ok, 'and an approve');
    const hist = (await raw(finance.sock, 'riderPay:payouts', { riderId: rider.user.id })).data;
    ok(hist?.payouts?.[0]?.id === payout.id && hist.payouts[0].status === 'sending', 'the payout history shows it as sending');

    section('pawaPay completes it (the callback): lines paid with the receipt, the rider is told');
    fake.finish(payout.id, 'COMPLETED');
    ok((await callback(payout.id, 'COMPLETED')) === 200, 'the pawaPay callback is accepted');
    const paidLine = await until(async () => { const l = await lineOf(aLines[0].id); return l?.status === 'paid' ? l : null; });
    ok(paidLine?.paidRef?.startsWith('FAKE-RCPT-') && paidLine.payoutId === payout.id, 'the line is paid with pawaPay\'s receipt', JSON.stringify(paidLine));
    ok((await lineOf(aLines[1].id))?.status === 'paid', 'and the other line too');
    const paidNotice = await until(async () => rider.heard.find((h) => h.ev === 'notification:new' && h.p.title === 'Incentive paid'));
    ok(!!paidNotice && /\$0\.75 was sent to your mobile-money number \+243 81 ••• ••78/.test(paidNotice.p.body), 'the rider gets the paid notice', paidNotice?.p?.body ?? '');
    ok((await callback(payout.id, 'COMPLETED')) === 200 && (await mine()).lines.filter((l) => l.status === 'paid').length >= 2, 'a repeated callback changes nothing');
    ok(rider.heard.filter((h) => h.ev === 'notification:new' && h.p.title === 'Incentive paid').length === 1, 'and sends no second notice');
    ok((await raw(finance.sock, 'riderPay:payouts', { riderId: rider.user.id })).data.payouts[0].status === 'paid', 'the history shows it paid');
    ok((await callback('00000000-0000-4000-8000-000000000000', 'COMPLETED')) === 200, 'a callback for a payout nobody owns is acknowledged and ignored');

    // ── 3. Failure ───────────────────────────────────────────────────────────────────────────────────────────────────
    section('A payout pawaPay fails: the lines go back to approved with the reason, finance is told, and it can be paid again');
    const B = await journey();
    const bLines = await linesOf(B);
    await approveAll(bLines);
    finance.heard.length = 0;
    const pb = await raw(finance.sock, 'riderPay:payMobileMoney', { riderId: rider.user.id });
    ok(pb.ok && pb.data.status === 'sending', 'order B\'s lines are being paid');
    fake.finish(pb.data.id, 'FAILED', 'The recipient has insufficient limits.');
    await callback(pb.data.id, 'FAILED');
    const back = await until(async () => { const l = await lineOf(bLines[0].id); return l?.status === 'approved' ? l : null; });
    ok(back?.payoutNote === 'The recipient has insufficient limits.' && back.paidRef === null, 'back to approved, with pawaPay\'s reason on the line', JSON.stringify(back));
    const failedNotice = await until(async () => finance.heard.find((h) => h.ev === 'notification:new' && h.p.title === 'Rider payout failed'));
    ok(!!failedNotice && /insufficient limits/.test(failedNotice.p.body), 'finance is told', failedNotice?.p?.body ?? '');
    ok((await raw(finance.sock, 'riderPay:payouts', { riderId: rider.user.id })).data.payouts[0].status === 'failed', 'the history shows it failed');
    fake.setMode('reject');
    const refused = await raw(finance.sock, 'riderPay:payMobileMoney', { riderId: rider.user.id });
    ok(!refused.ok && /pawaPay refused the payout: The recipient could not be found\./.test(refused.error ?? ''), 'a payout pawaPay refuses outright fails at once', refused.error ?? '');
    ok((await lineOf(bLines[0].id))?.status === 'approved', 'the lines stay approved');
    fake.setMode('accept');
    const retry = await raw(finance.sock, 'riderPay:payMobileMoney', { riderId: rider.user.id });
    ok(retry.ok && retry.data.id !== pb.data.id, 'paid again as a NEW payout');
    fake.finish(retry.data.id, 'COMPLETED');
    await callback(retry.data.id, 'COMPLETED');
    ok(!!(await until(async () => (await lineOf(bLines[0].id))?.status === 'paid')), 'and it completes');

    // ── 4. Clawback ──────────────────────────────────────────────────────────────────────────────────────────────────
    section('A "not received" dispute decided for the customer takes the credit back');
    const dispute = async (o, category, outcome, type = 'dispute') => {
      const d = await raw(cust.sock, 'disputes:open', { orderId: o.id, type, reason: 'The parcel never reached me', category });
      if (!d.ok) throw new Error(`disputes:open: ${d.error}`);
      return d.data;
    };
    const C = await journey(); // pending credits, not approved yet
    const cLines = await linesOf(C);
    const dc = await dispute(C, 'not_received');
    const decided = await raw(admin.sock, 'disputes:decide', { id: dc.id, outcome: 'refund_full', reason: 'Checked with the rider' });
    ok(decided.ok, 'support refunds the "not received" dispute in full', decided.error ?? '');
    const cAfter = await until(async () => { const ls = await linesOf(C); return ls.find((l) => l.basis === 'delivery')?.status === 'voided' ? ls : null; });
    const cDel = cAfter?.find((l) => l.basis === 'delivery');
    ok(/^Delivery not received \(dispute /.test(cDel?.voidReason ?? ''), 'the pending DELIVERY credit is voided with the reason', JSON.stringify(cDel));
    ok(cAfter?.find((l) => l.basis === 'pickup')?.status === 'pending', 'the pickup credit stays (the parcel did reach the warehouse)');
    ok(!(await mine()).lines.some((l) => l.orderReference === C.reference && l.adjustsId), 'and no adjustment line (nothing was paid)');
    const cancelled = await until(async () => rider.heard.find((h) => h.ev === 'notification:new' && h.p.title === 'Incentive cancelled'));
    ok(!!cancelled, 'the rider is told the incentive was cancelled', cancelled?.p?.body ?? '');
    void cLines;

    const D = await journey();
    const dLines = await linesOf(D);
    await approveAll(dLines);
    const hand2 = await raw(finance.sock, 'riderPay:markPaid', { ids: dLines.map((l) => l.id), reference: `CASH-${tag}` });
    ok(hand2.ok, 'order D\'s credits are approved and PAID (by hand)', hand2.error ?? '');
    const dd = await dispute(D, 'not_received');
    ok((await raw(admin.sock, 'disputes:decide', { id: dd.id, outcome: 'refund_full', reason: 'Never arrived' })).ok, 'support decides for the customer');
    const adj = await until(async () => { const ls = (await mine()).lines.filter((l) => l.orderReference === D.reference && l.adjustsId); return ls.length === 1 ? ls : null; });
    ok(!!adj, 'the paid delivery credit gets a negative adjustment line (the pickup credit stays)', JSON.stringify((await mine()).lines.filter((l) => l.orderReference === D.reference).map((l) => [l.basis, l.amountUsd, l.status])));
    ok(adj?.every((a) => a.status === 'pending' && a.amountUsd < 0 && a.parcels < 0 && dLines.some((o) => o.id === a.adjustsId && o.basis === 'delivery' && a.basis === 'delivery' && o.amountUsd === -a.amountUsd)), 'pending, negative, same basis, linked to the original', JSON.stringify(adj));
    ok((await mine()).lines.filter((l) => dLines.some((o) => o.id === l.id)).every((l) => l.status === 'paid'), 'the original lines stay paid (money is out)');
    const adjusted = await until(async () => rider.heard.find((h) => h.ev === 'notification:new' && h.p.title === 'Incentive adjusted'));
    ok(!!adjusted && /will be deducted from your next payment/.test(adjusted.p.body), 'the rider is told it will come off the next payment', adjusted?.p?.body ?? '');
    const fin = (await raw(finance.sock, 'riderPay:list', { riderId: rider.user.id, limit: 200 })).data.lines;
    ok(adj?.every((a) => fin.find((l) => l.id === a.id)?.adjustsId === a.adjustsId), 'finance sees the adjustment lines too');
    const adjAudit = (await raw(admin.sock, 'audit:list', { action: 'rider.earning.adjusted' })).data ?? [];
    ok(adjAudit.length >= 1, 'audited (rider.earning.adjusted)');

    section('Refunds after a real delivery keep the rider\'s pay');
    const E = await journey();
    const eLines = await linesOf(E);
    await approveAll(eLines);
    await raw(finance.sock, 'riderPay:markPaid', { ids: eLines.map((l) => l.id), reference: `CASH-E-${tag}` });
    const de = await dispute(E, 'damaged');
    ok((await raw(admin.sock, 'disputes:decide', { id: de.id, outcome: 'refund_full', reason: 'Damaged on arrival' })).ok, 'a damaged-goods dispute is refunded in full');
    await sleep(800);
    const eAfter = (await mine()).lines.filter((l) => l.orderReference === E.reference);
    ok(eAfter.length === eLines.length && eAfter.every((l) => l.status === 'paid' && !l.adjustsId), 'the rider keeps the pay: no void, no adjustment', JSON.stringify(eAfter.map((l) => [l.status, l.amountUsd])));
    const F = await journey();
    const fLines = await linesOf(F);
    const df = await dispute(F, 'defective', 'refund_full', 'return');
    await raw(admin.sock, 'returns:decide', { id: df.id, approve: true, reason: 'Approved' }).catch(() => null);
    await sleep(500);
    const fAfter = (await mine()).lines.filter((l) => l.orderReference === F.reference);
    ok(fAfter.length === fLines.length && fAfter.every((l) => l.status === 'pending' && !l.adjustsId), 'a return after a real delivery keeps the pending credits too');
  } finally {
    await restore().catch(() => null);
    await fake.stop();
    for (const s of [admin, finance, manager, operator, rider]) s.sock.close();
  }
  console.log(`\n${pass} passed, ${fails.length} failed`);
  if (fails.length) console.log(fails.map((f) => ` - ${f}`).join('\n'));
  process.exit(fails.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
