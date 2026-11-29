/* Per-parcel rider incentives, end to end on a RUNNING API seeded with `npm run seed` (throw-away database).
 *
 *   API_URL=http://localhost:3083 node test/rider-incentives-smoke.cjs
 *
 * Scenarios: (1) off (the default): a full order, pickup -> scan-in -> delivery with the customer's code, earns nothing, and the
 * rider's app is told so. (2) An admin switches it on with two rates (validated, admin-only; the rider hears the switch live and
 * never the rates). (3) Order B, two boxes: the pickup earns on the scan-in (not on the rider picking it up), the delivery at the
 * handover with the code; a repeated tap earns nothing more; a failed attempt earns nothing; totals, lines and work stats agree.
 * (4) A warehouse rate overrides the platform rate and is cleared again; only finance sets it. (5) Finance lists the period,
 * a warehouse manager reads their own warehouse only, nobody else reads; approve -> mark paid with a reference (the rider is
 * told, in French too) -> void with a reason; paid is final. (6) The CSV in both languages. (7) The old rider:earnings name, called
 * with no body, still answers work stats. It switches settings for itself and puts them back.
 */
const { io } = require('socket.io-client');
const { kyc } = require('./kyc.cjs');
const { tasksOf, withScans } = require('./journey.cjs');
const API = process.env.API_URL ?? 'http://localhost:3083';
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
  for (const ev of ['settings:updated', 'notification:new', 'earnings:updated']) sock.on(ev, (p) => heard.push({ ev, p }));
  return { token: r.json.accessToken, user: r.json.user, sock, heard };
};
const register = async (label, role = 'customer') => {
  const r = await rest('/api/v1/auth/register', { email: `${label}${tag}@inc.test`, password: 'Inc-Pass-2026', name: `${label} user`, role });
  if (r.status !== 201) throw new Error(`register ${label}: ${r.status} ${JSON.stringify(r.json)}`);
  return { token: r.json.accessToken, user: r.json.user, sock: await connect(r.json.accessToken) };
};
const SELLER_PIN = { lat: -4.3031, lng: 15.3033 };
const KALAMU = { commune: 'Kalamu', pin: { lat: -4.3366, lng: 15.3175 } };
const addr = (p) => JSON.stringify({ line1: '1 Test Street', city: 'Kinshasa', phone: '+243 811 111 111', commune: p.commune, geo: p.pin });
const near = (a, b) => Math.abs(a - b) < 0.0051;

(async () => {
  const admin = await login('admin@somba.app');
  const finance = await login('finance@somba.app');
  const manager = await login('warehouse@somba.app'); // Entrepôt Kinshasa, manager
  const operator = await login('operator@somba.app'); // Entrepôt Kinshasa, operator
  const limete = await login('warehouse.limete@somba.app'); // another warehouse, supervisor
  const support = await login('support@somba.app').catch(() => null);
  const rider = await login('rider@somba.app'); // Entrepôt Kinshasa
  const KEYS = ['productModeration', 'requireDeliveryCode', 'requireVerifiedForCheckout', 'expressDeliveryEnabled', 'requireParcelScan', 'riderIncentivesEnabled', 'riderRatePickupUsd', 'riderRateDeliveryUsd'];
  const was = Object.fromEntries(await Promise.all(KEYS.map(async (k) => [k, (await raw(admin.sock, 'settings:get')).data?.[k]])));
  const set = (key, value, who = admin) => raw(who.sock, 'settings:set', { key, value: String(value) });
  for (const [k, v] of Object.entries({ productModeration: 'false', requireDeliveryCode: 'true', requireVerifiedForCheckout: 'false', expressDeliveryEnabled: 'false', requireParcelScan: 'true' })) await set(k, v);
  await set('riderIncentivesEnabled', 'false');
  let hubId = null;
  const restore = async () => {
    for (const [k, v] of Object.entries(was)) if (v !== undefined && v !== null) await set(k, v);
    if (was.riderIncentivesEnabled === undefined) await set('riderIncentivesEnabled', 'false');
    if (hubId) await raw(finance.sock, 'riderPay:setHubRate', { hubId, ratePickupUsd: null, rateDeliveryUsd: null });
  };

  try {
    const shop = await (async () => {
      const u = await register('ishop', 'seller');
      const store = (await raw(u.sock, 'sellers:register', kyc(`Incentive Store ${tag}`))).data;
      await raw(admin.sock, 'sellers:setStatus', { id: store.id, status: 'approved' });
      await raw(u.sock, 'sellers:update', { pickupAddress: '14 Avenue du Commerce, Gombe', pickupLat: SELLER_PIN.lat, pickupLng: SELLER_PIN.lng });
      return { ...u, store };
    })();
    const prod = (await raw(shop.sock, 'products:create', { name: `Incentive lamp ${tag}`, price: 20, category: 'Electronics', stock: 200 })).data;
    const cust = await register('ibuyer');
    const place = async () => {
      const r = await raw(cust.sock, 'orders:create', { items: [{ productId: prod.id, qty: 1 }], paymentMethod: 'stripe_card', shippingAddress: addr(KALAMU) });
      if (!r.ok) throw new Error(`orders:create: ${r.error}`);
      return r.data;
    };
    const live = async (orderId, kind) => (await tasksOf(admin, orderId)).filter((t) => t.kind === kind && t.status !== 'failed');
    const assign = async (taskId, who = admin) => { const a = await raw(who.sock, 'logistics:assign', { taskId, riderId: rider.user.id }); if (!a.ok) throw new Error(`assign: ${a.error}`); return a; };
    const move = (taskId, status, extra = {}) => req(rider.sock, 'delivery:updateStatus', { taskId, status, ...extra });
    const mine = async (body = {}) => (await raw(rider.sock, 'rider:earnings', { limit: 50, ...body })).data;
    const pay = (who, body = {}) => raw(who.sock, 'riderPay:list', body);
    const riderRow = async (who = finance, body = {}) => ((await pay(who, body)).data?.riders ?? []).find((r) => r.riderId === rider.user.id);

    /** A full order: ready with `boxes` boxes, pickup assigned + collected + scanned in, then the delivery assigned, collected and handed over with the code. */
    const journey = async (boxes, { handOver = true, failFirst = false } = {}) => {
      const o = await place();
      const pickup = await until(async () => (await live(o.id, 'pickup'))[0]);
      if (!pickup) throw new Error('no pickup leg');
      const ready = await raw(shop.sock, 'orders:sellerReady', { orderId: o.id, boxCount: boxes });
      if (!ready.ok) throw new Error(`sellerReady: ${ready.error}`);
      await assign(pickup.id);
      const picked = await move(pickup.id, 'picked_up');
      const afterPick = await mine();
      await req(operator.sock, 'logistics:scanIn', { taskId: pickup.id });
      const delivery = await until(async () => (await live(o.id, 'delivery'))[0]);
      if (!delivery) throw new Error('no delivery leg');
      await assign(delivery.id, manager);
      await move(delivery.id, 'picked_up');
      await move(delivery.id, 'in_transit');
      let failed = null;
      if (failFirst) failed = await move(delivery.id, 'failed', { reason: 'Customer not reachable' });
      let handed = null;
      const code = (await raw(cust.sock, 'orders:deliveryCode', { orderId: o.id })).data?.code;
      if (handOver && !failFirst) handed = await move(delivery.id, 'delivered', { code });
      return { o, pickup, delivery, picked, afterPick, failed, handed, code };
    };

    // ── 1. Off by default ────────────────────────────────────────────────────────────────────────────────────────────
    section('Switched off (the default): a full order earns nothing and the rider is told');
    const pub0 = (await raw(rider.sock, 'settings:get')).data;
    ok(pub0?.riderIncentivesEnabled === 'false', 'the rider app reads riderIncentivesEnabled = false', JSON.stringify(pub0?.riderIncentivesEnabled));
    ok(!('riderRatePickupUsd' in pub0) && !('riderRateDeliveryUsd' in pub0), 'and no rates');
    const stats0 = (await raw(rider.sock, 'rider:workStats')).data;
    const A = await journey(2);
    ok(A.handed?.ok === true, 'order A: pickup, scan-in, delivery with the customer\'s code all went through', A.handed?.error ?? '');
    const off = await mine();
    ok(off?.enabled === false && off.lines.length === 0 && off.today.amountUsd === 0, 'rider:earnings: enabled false, no lines, no money', JSON.stringify(off?.today));
    ok((await pay(finance)).data?.riders.length === 0, 'nothing in the finance list either');
    const stats1 = (await raw(rider.sock, 'rider:workStats')).data;
    ok(stats1.pickups === stats0.pickups + 2 && stats1.deliveries === stats0.deliveries + 2 && stats1.parcels === stats0.parcels + 4, 'work stats still count the parcels (2 picked up, 2 delivered), incentives or not', JSON.stringify([stats0.parcels, stats1.parcels]));
    ok(['totalTasks', 'completed', 'active', 'failed', 'completedToday', 'completedLast7Days', 'successRate', 'byKind', 'delivered'].every((k) => k in stats1), 'and every field old apps read is still there');

    // ── 2. Switch on ─────────────────────────────────────────────────────────────────────────────────────────────────
    section('An admin switches it on (validated, admin-only, rates private)');
    ok(!(await set('riderIncentivesEnabled', 'true', rider)).ok && !(await set('riderRatePickupUsd', '9', cust)).ok && !(await set('riderRateDeliveryUsd', '9', manager)).ok, 'a rider, a customer and a warehouse manager cannot change it');
    for (const [k, v, msg] of [['riderRatePickupUsd', '-1', /Pickup rate/], ['riderRatePickupUsd', '101', /Pickup rate/], ['riderRateDeliveryUsd', 'abc', /Delivery rate/], ['riderRateDeliveryUsd', '0.123', /two decimals/], ['riderIncentivesEnabled', 'maybe', /switch/], ['riderIncentivePeriod', 'daily', /period/i]]) {
      const r = await set(k, v);
      ok(!r.ok && msg.test(r.error ?? ''), `${k} = ${v} is refused`, r.error ?? 'was accepted');
    }
    rider.heard.length = 0;
    ok((await set('riderRatePickupUsd', '0.25', finance)).ok && (await set('riderRateDeliveryUsd', '0.5', finance)).ok && (await set('riderIncentivePeriod', 'weekly')).ok, 'finance sets the two rates, the super admin the period');
    ok((await set('riderIncentivesEnabled', 'true')).ok, 'the super admin switches it on');
    const live1 = await until(async () => rider.heard.filter((h) => h.ev === 'settings:updated').pop());
    ok(live1?.p?.riderIncentivesEnabled === 'true' && !('riderRatePickupUsd' in live1.p), 'the rider hears the switch live (settings:updated) and never the rates', JSON.stringify(live1?.p && Object.keys(live1.p).filter((k) => /rider/.test(k))));
    const staffSet = (await raw(manager.sock, 'settings:get')).data;
    ok(staffSet?.riderRatePickupUsd === '0.25' && (await raw(finance.sock, 'settings:get')).data?.riderRateDeliveryUsd === '0.5', 'warehouse staff and finance read the rates');
    ok(!('riderRatePickupUsd' in ((await raw(cust.sock, 'settings:get')).data ?? {})) && !('riderRateDeliveryUsd' in ((await raw(shop.sock, 'settings:get')).data ?? {})), 'a customer and a seller do not');

    // ── 3. Earning ───────────────────────────────────────────────────────────────────────────────────────────────────
    section('Order B (two boxes): the pickup earns on the scan-in, the delivery at the handover');
    const B = await journey(2);
    ok(B.picked?.ok && B.afterPick?.lines.length === 0, 'the rider collecting the parcel earns nothing yet (a fake pickup would otherwise pay)', JSON.stringify(B.afterPick?.lines.length));
    ok(B.handed?.ok === true, 'order B is delivered with the code', B.handed?.error ?? '');
    let v = await mine();
    const bl = v.lines.filter((l) => l.orderReference === B.o.reference);
    const bp = bl.find((l) => l.basis === 'pickup');
    const bd = bl.find((l) => l.basis === 'delivery');
    ok(bl.length === 2 && bp?.parcels === 2 && bp.rateUsd === 0.25 && bp.amountUsd === 0.5 && bp.status === 'pending', 'pickup: 2 boxes x $0.25 = $0.50, pending', JSON.stringify(bp));
    ok(bd?.parcels === 2 && bd.rateUsd === 0.5 && bd.amountUsd === 1 && bd.kind === 'delivery', 'delivery: 2 boxes x $0.50 = $1.00', JSON.stringify(bd));
    ok(v.enabled === true && v.today.pickups === 2 && v.today.deliveries === 2 && v.today.parcels === 4 && v.today.amountUsd === 1.5 && v.today.pendingUsd === 1.5 && v.today.paidUsd === 0, 'today: 2 + 2 parcels, $1.50 pending, nothing paid', JSON.stringify(v.today));
    ok(v.week.amountUsd === 1.5 && v.periodTotals.amountUsd === 1.5 && /^\d{4}-\d{2}-\d{2}$/.test(v.period.key), 'this week and the pay period agree', JSON.stringify(v.week));
    ok(v.lines.every((l) => !('riderId' in l) || l.riderId === rider.user.id), 'only the rider\'s own lines');
    const again = await move(B.delivery.id, 'delivered', { code: B.code });
    await sleep(300);
    ok(again.ok && (await mine()).lines.length === 2, 'a repeated tap on "delivered" earns nothing more');
    const dup = await req(operator.sock, 'logistics:scanIn', { taskId: B.pickup.id });
    await sleep(300);
    ok((await mine()).lines.length === 2, 'scanning the parcel in again earns nothing more', dup?.error ?? '');
    const live2 = rider.heard.filter((h) => h.ev === 'earnings:updated');
    ok(live2.length >= 2, 'the rider app is told live when a line is earned (earnings:updated)', `${live2.length}`);

    section('A failed attempt earns nothing (the pickup still does)');
    const C = await journey(1, { failFirst: true });
    ok(C.failed?.ok === true, 'order C: the delivery fails ("Customer not reachable")', C.failed?.error ?? '');
    v = await mine();
    const cl = v.lines.filter((l) => l.orderReference === C.o.reference);
    ok(cl.length === 1 && cl[0].basis === 'pickup' && cl[0].parcels === 1, 'only the pickup of order C earned: $0.25, no delivery line', JSON.stringify(cl.map((l) => l.basis)));
    const retry = await until(async () => (await tasksOf(admin, C.o.id)).find((x) => x.kind === 'delivery' && x.status === 'unassigned' && x.id !== C.delivery.id));
    ok(!!retry, 'the retry is a new leg');
    await assign(retry.id, manager);
    await move(retry.id, 'picked_up');
    await move(retry.id, 'in_transit');
    const code = (await raw(cust.sock, 'orders:deliveryCode', { orderId: C.o.id })).data?.code;
    const done = await move(retry.id, 'delivered', { code });
    ok(done.ok, 'the retry is handed over', done.error ?? '');
    v = await mine();
    ok(v.lines.filter((l) => l.orderReference === C.o.reference && l.basis === 'delivery').length === 1, 'and earns the delivery once');

    // ── 4. Warehouse rate ────────────────────────────────────────────────────────────────────────────────────────────
    section('A warehouse rate overrides the platform rate; only finance sets it');
    hubId = rider.user.hubId ?? (await raw(rider.sock, 'me:get')).data?.hubId;
    const denied = await raw(manager.sock, 'hubSettings:update', { hubId, ratePickupUsd: 5 });
    ok(!denied.ok && /Only finance admins/.test(denied.error ?? ''), 'a warehouse manager cannot change it', denied.error ?? 'was allowed');
    const deniedAdmin = await raw(operator.sock, 'riderPay:setHubRate', { hubId, ratePickupUsd: 5 });
    ok(!deniedAdmin.ok, 'an operator cannot either');
    const seen = await raw(manager.sock, 'hubSettings:get', {});
    ok(seen.ok && seen.data.ratePickupUsd === null && seen.data.rateDeliveryUsd === null, 'the manager reads it (null = the platform rate)', JSON.stringify([seen.data?.ratePickupUsd]));
    const bad = await raw(finance.sock, 'riderPay:setHubRate', { hubId, ratePickupUsd: 0.123 });
    ok(!bad.ok && /two decimals/.test(bad.error ?? ''), 'a rate with three decimals is refused', bad.error ?? '');
    const setRate = await raw(finance.sock, 'riderPay:setHubRate', { hubId, ratePickupUsd: 0.4 });
    ok(setRate.ok && setRate.data.hubs.find((h) => h.hubId === hubId)?.ratePickupUsd === 0.4, 'finance sets the pickup rate of the warehouse to $0.40', setRate.error ?? '');
    ok((await raw(manager.sock, 'hubSettings:get', {})).data?.ratePickupUsd === 0.4, 'the manager sees $0.40 (read only)');
    const D = await journey(2);
    v = await mine();
    const dl = v.lines.filter((l) => l.orderReference === D.o.reference);
    ok(dl.find((l) => l.basis === 'pickup')?.rateUsd === 0.4 && dl.find((l) => l.basis === 'pickup')?.amountUsd === 0.8, 'order D pickup earned at $0.40 (the warehouse rate wins): 2 x 0.40 = $0.80');
    ok(dl.find((l) => l.basis === 'delivery')?.rateUsd === 0.5, 'its delivery still at the platform $0.50 (no override for it)');
    ok((await raw(finance.sock, 'riderPay:setHubRate', { hubId, ratePickupUsd: null })).ok && (await raw(manager.sock, 'hubSettings:get', {})).data?.ratePickupUsd === null, 'finance clears it again');
    v = await mine();
    ok(v.lines.find((l) => l.orderReference === B.o.reference && l.basis === 'pickup')?.rateUsd === 0.25 && v.lines.find((l) => l.orderReference === D.o.reference && l.basis === 'pickup')?.rateUsd === 0.4, 'and lines already earned keep the rate of their day');

    // ── 5. Finance ───────────────────────────────────────────────────────────────────────────────────────────────────
    section('Finance: who reads, approve, mark paid, void');
    const row = await riderRow();
    ok(row && row.pickups === 5 && row.deliveries === 5 && row.parcels === 10 && near(row.amountUsd, 0.5 + 1 + 0.25 + 0.5 + 0.8 + 1) && row.status === 'pending', 'the period lists the rider: 5 pickups, 5 deliveries, 10 parcels, pending', JSON.stringify(row));
    const lst = (await pay(admin)).data;
    ok(lst.canManage === true && lst.rates.pickupUsd === 0.25 && lst.periods.includes(lst.period.key), 'the super admin reads the same, with the rates and the periods');
    const mgr = await pay(manager);
    ok(mgr.ok && mgr.data.canManage === false && mgr.data.riders.some((r) => r.riderId === rider.user.id), 'the warehouse manager reads their own warehouse, read-only', mgr.error ?? '');
    const lim = await pay(limete);
    ok(!lim.ok, 'a supervisor cannot read rider pay', lim.error ?? 'was allowed');
    ok(!(await pay(operator)).ok && !(await pay(rider)).ok && !(await pay(cust)).ok && !(await pay(shop)).ok, 'neither an operator, a rider, a customer nor a seller');
    if (support) ok(!(await pay(support)).ok, 'nor a support admin');
    ok(!(await raw(manager.sock, 'riderPay:approve', { period: lst.period.key })).ok && !(await raw(operator.sock, 'riderPay:markPaid', { period: lst.period.key, reference: 'x1' })).ok, 'a manager cannot approve or pay');
    const lines1 = (await pay(finance, { riderId: rider.user.id, period: lst.period.key })).data;
    ok(lines1.lines.length === 6 && lines1.lines.every((l) => l.status === 'pending'), 'one rider\'s lines: 6, all pending', `${lines1.lines?.length}`);
    const pageA = (await pay(finance, { riderId: rider.user.id, limit: 4 })).data;
    const pageB = (await pay(finance, { riderId: rider.user.id, limit: 4, cursor: pageA.nextCursor })).data;
    const ids = [...pageA.lines, ...pageB.lines].map((l) => l.id);
    ok(ids.length === 6 && new Set(ids).size === 6 && pageA.nextCursor !== null && pageB.nextCursor === null, 'cursor pages of 4 join up with no repeat');
    const early = await raw(finance.sock, 'riderPay:markPaid', { ids, reference: 'MP-EARLY' });
    ok(!early.ok && /Approve them first/.test(early.error ?? ''), 'a pending line cannot be paid before it is approved', early.error ?? '');
    const approveTwo = await raw(finance.sock, 'riderPay:approve', { ids: lines1.lines.slice(0, 2).map((l) => l.id) });
    ok(approveTwo.ok && approveTwo.data.updated === 2, 'finance approves two lines');
    const approveRest = await raw(finance.sock, 'riderPay:approve', { period: lst.period.key, riderId: rider.user.id });
    ok(approveRest.ok && approveRest.data.updated === 4, 'and the rest of the rider\'s period');
    ok((await riderRow())?.status === 'approved', 'the rider shows approved');
    rider.heard.length = 0;
    const noRef = await raw(finance.sock, 'riderPay:markPaid', { ids, reference: '' });
    ok(!noRef.ok && /Payment reference/.test(noRef.error ?? ''), 'a payment needs a reference', noRef.error ?? '');
    const payOne = lines1.lines[0];
    const toVoid = lines1.lines[1];
    const voided = await raw(finance.sock, 'riderPay:void', { id: toVoid.id, reason: 'Boxes were not handed over' });
    ok(voided.ok && voided.data.updated === 1, 'finance voids one line with a reason');
    ok(!(await raw(finance.sock, 'riderPay:void', { id: toVoid.id, reason: 'again and again' })).ok && !(await raw(finance.sock, 'riderPay:void', { id: payOne.id, reason: 'x' })).ok, 'a voided line cannot be voided again, and a reason is required');
    const paid = await raw(finance.sock, 'riderPay:markPaid', { period: lst.period.key, riderId: rider.user.id, reference: `MP-${tag}` });
    const owed = Math.round((row.amountUsd - toVoid.amountUsd) * 100) / 100;
    ok(paid.ok && paid.data.updated === 5 && paid.data.reference === `MP-${tag}` && near(paid.data.amountUsd, owed), `marked paid: 5 lines (the voided one is left out), $${owed.toFixed(2)}, with the reference`, paid.error ?? JSON.stringify(paid.data));
    const note = await until(async () => rider.heard.filter((h) => h.ev === 'notification:new' && h.p?.title === 'Incentive paid').pop());
    ok(note && /was paid\. Reference MP-/.test(note.p.body) && note.p.titleFr === 'Prime payée' && /^Versement de .* pour 8 colis\. Référence MP-/.test(note.p.bodyFr ?? ''), 'the rider is told (in-app, with the French text)', JSON.stringify(note?.p && [note.p.title, note.p.body, note.p.titleFr, note.p.bodyFr]));
    ok(note?.p?.link === '/rider/work', 'the notice opens the rider\'s work page', note?.p?.link);
    ok(!(await raw(finance.sock, 'riderPay:markPaid', { ids, reference: 'MP-AGAIN' })).ok, 'paid lines cannot be paid again');
    v = await mine();
    ok(v.today.paidUsd > 0 && v.today.pendingUsd === 0 && v.lines.filter((l) => l.status === 'paid').length === 5 && v.lines.find((l) => l.status === 'paid')?.paidRef === `MP-${tag}`, 'the rider sees paid lines with the reference', JSON.stringify(v.today));
    const voidedLine = v.lines.find((l) => l.id === toVoid.id);
    ok(voidedLine?.status === 'voided' && voidedLine.voidReason === 'Boxes were not handed over' && voidedLine.amountUsd === toVoid.amountUsd, 'the voided line stays, with its reason and its original amount');
    ok(near(v.periodTotals.amountUsd, owed) && near(v.periodTotals.paidUsd, owed), 'and no longer counts in the totals', JSON.stringify(v.periodTotals));
    const clawed = await raw(finance.sock, 'riderPay:void', { id: payOne.id, reason: 'Paid by mistake, clawed back' });
    ok(clawed.ok, 'a paid line can still be voided (a clawback)', clawed.error ?? '');
    const audit = (await raw(admin.sock, 'audit:list', { action: 'rider.pay.paid' })).data ?? [];
    ok(audit.some((a) => a.entity === 'rider_earning' && /ref MP-/.test(a.detail ?? '') && a.role === 'admin_finance' && (a.detailFr ?? '').includes('réf. MP-')), 'the payment is in the audit log, with a French detail');
    ok(((await raw(admin.sock, 'audit:list', { action: 'rider.earning.voided' })).data ?? []).length >= 2 && ((await raw(admin.sock, 'audit:list', { action: 'rider.pay.approved' })).data ?? []).length >= 2, 'so are the approvals and the voids');

    // ── 6. CSV ──────────────────────────────────────────────────────────────────────────────────────────────────────
    section('CSV export of a period');
    let csv = await raw(finance.sock, 'riderPay:export', { period: lst.period.key, locale: 'en' });
    const en = (csv.data?.csv ?? '').replace(/^﻿/, '').trim().split('\r\n');
    ok(csv.ok && /^rider-pay-\d{4}-\d{2}-\d{2}\.csv$/.test(csv.data.filename) && en.length === csv.data.rows + 1 && csv.data.rows >= 6 && en[0].startsWith('Period start (UTC),Rider,Warehouse,Order'), 'finance exports the period, English headings', csv.error ?? en[0]);
    ok(en.some((l) => l.includes(B.o.reference) && l.includes('Paid') && l.includes(`MP-${tag}`)) && en.some((l) => l.includes('Voided') && l.includes('Boxes were not handed over')), 'with the status, the reference and the void reason');
    csv = await raw(manager.sock, 'riderPay:export', { period: lst.period.key, locale: 'fr' });
    ok(csv.ok && csv.data.csv.includes('Début de période (UTC),Livreur,Entrepôt') && csv.data.csv.includes('Payé') && csv.data.csv.includes('Annulé'), 'a warehouse manager exports their own warehouse, French headings and statuses', csv.error ?? '');
    ok(!(await raw(limete.sock, 'riderPay:export', {})).ok && !(await raw(cust.sock, 'riderPay:export', {})).ok, 'a supervisor and a customer cannot');

    // ── 7. Old name ────────────────────────────────────────────────────────────────────────────────────────────────
    section('The old rider:earnings name (no body, or an empty one) still answers work stats');
    const old = await new Promise((r) => rider.sock.emit('rider:earnings', r));
    ok(old?.ok && 'completed' in old.data && 'successRate' in old.data && !('lines' in old.data), 'no body: the work stats an older app expects', JSON.stringify(old && Object.keys(old.data ?? {})));
    ok(!(await raw(cust.sock, 'rider:earnings', { limit: 5 })).ok && !(await raw(finance.sock, 'rider:earnings', { limit: 5 })).ok, 'only riders read their earnings');
    const oldEmpty = await raw(rider.sock, 'rider:earnings', {});
    ok(oldEmpty.ok && 'completed' in oldEmpty.data && !('lines' in oldEmpty.data), 'an empty body is the old name too');

    // ── 8. Off again ────────────────────────────────────────────────────────────────────────────────────────────────
    section('Switched off again: nothing more is credited, what was earned stays');
    await set('riderIncentivesEnabled', 'false');
    const before = (await mine()).lines.length;
    const E = await journey(1);
    ok(E.handed?.ok === true && (await mine()).lines.length === before, 'order E completes and earns nothing');
    ok((await mine()).enabled === false && before > 0, 'the app is told it is off, the earned lines remain');
    await restore();
  } catch (e) {
    fails.push(`crashed: ${e.stack ?? e}`);
    console.log(`  ❌ crashed: ${e.stack ?? e}`);
    try { await restore(); } catch {}
  }
  console.log(`\n${pass} passed, ${fails.length} failed`);
  if (fails.length) console.log(fails.map((f) => ` - ${f}`).join('\n'));
  process.exit(fails.length ? 1 : 0);
})();
