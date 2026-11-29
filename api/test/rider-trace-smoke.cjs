/* Trace ledger and rider position, end to end on a RUNNING API seeded with `npm run seed` (throw-away database).
 *
 *   API_URL=http://localhost:3081 node test/rider-trace-smoke.cjs
 *
 * Scenarios: (1) the rider's position: `rider:position` is refused quietly while off shift, stored once clocked in, throttled
 * (15 s / 30 m) and stored again after a move of 100 m. (2) Order A, two boxes: the pickup is given to one rider, then
 * taken over by another (`unassigned` + `assigned`), collected, put on the road, scanned in at the warehouse; its delivery is
 * assigned, collected, put on the road and handed over. (3) Order B: a failed attempt ("customer not reachable"), whose retry
 * (a new leg) starts a clean trace. (4) `trace:list` for a task, an order and a rider over a period (cursor pages that join up,
 * oldest-first for a task, newest-first for a rider), who may read what (warehouse of another hub, operator, seller, customer),
 * `rider:history` (own rows only), the CSV export, and a ledger that agrees with every task row (a status with no row, a
 * double row). It switches settings for itself and puts them back.
 */
const { io } = require('socket.io-client');
const { kyc } = require('./kyc.cjs');
const { tasksOf, withScans } = require('./journey.cjs');
const API = process.env.API_URL ?? 'http://localhost:3081';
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
  return { token: r.json.accessToken, user: r.json.user, sock: await connect(r.json.accessToken) };
};
const register = async (label, role = 'customer') => {
  const r = await rest('/api/v1/auth/register', { email: `${label}${tag}@trace.test`, password: 'Trace-Pass-2026', name: `${label} user`, role });
  if (r.status !== 201) throw new Error(`register ${label}: ${r.status} ${JSON.stringify(r.json)}`);
  return { token: r.json.accessToken, user: r.json.user, sock: await connect(r.json.accessToken) };
};
const SELLER_PIN = { lat: -4.3031, lng: 15.3033 };
const KALAMU = { commune: 'Kalamu', pin: { lat: -4.3366, lng: 15.3175 } };
const addr = (p) => JSON.stringify({ line1: '1 Test Street', city: 'Kinshasa', phone: '+243 811 111 111', commune: p.commune, geo: p.pin });
const days = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

(async () => {
  const admin = await login('admin@somba.app');
  const manager = await login('warehouse@somba.app'); // Entrepôt Kinshasa, manager
  const operator = await login('operator@somba.app'); // Entrepôt Kinshasa, operator
  const limete = await login('warehouse.limete@somba.app'); // another warehouse, supervisor
  const rider = await login('rider@somba.app'); // Entrepôt Kinshasa
  const KEYS = ['productModeration', 'requireDeliveryCode', 'requireVerifiedForCheckout', 'expressDeliveryEnabled', 'requireParcelScan'];
  const was = Object.fromEntries(await Promise.all(KEYS.map(async (k) => [k, (await raw(admin.sock, 'settings:get')).data?.[k]])));
  const set = (key, value) => raw(admin.sock, 'settings:set', { key, value: String(value) });
  for (const [k, v] of Object.entries({ productModeration: 'false', requireDeliveryCode: 'false', requireVerifiedForCheckout: 'false', expressDeliveryEnabled: 'false', requireParcelScan: 'true' })) await set(k, v);
  const restore = async () => { for (const [k, v] of Object.entries(was)) if (v !== undefined && v !== null) await set(k, v); };

  try {
    // A second rider at the same warehouse, to take the pickup over from (the rider never signs in).
    const made = await raw(admin.sock, 'roles:createStaff', { email: `rider2${tag}@trace.test`, name: 'Second Rider', role: 'rider', phone: '+243800000002', hubId: rider.user.hubId ?? (await raw(rider.sock, 'me:get')).data?.hubId });
    if (!made.ok) throw new Error(`createStaff: ${made.error}`);
    const rider2 = { id: made.data.id };

    const shop = await (async () => {
      const u = await register('tshop', 'seller');
      const store = (await raw(u.sock, 'sellers:register', kyc(`Trace Store ${tag}`))).data;
      await raw(admin.sock, 'sellers:setStatus', { id: store.id, status: 'approved' });
      await raw(u.sock, 'sellers:update', { pickupAddress: '14 Avenue du Commerce, Gombe', pickupLat: SELLER_PIN.lat, pickupLng: SELLER_PIN.lng });
      return { ...u, store };
    })();
    const prod = (await raw(shop.sock, 'products:create', { name: `Trace lamp ${tag}`, price: 20, category: 'Electronics', stock: 80 })).data;
    const cust = await register('tbuyer');
    const place = async () => {
      const r = await raw(cust.sock, 'orders:create', { items: [{ productId: prod.id, qty: 1 }], paymentMethod: 'stripe_card', shippingAddress: addr(KALAMU) });
      if (!r.ok) throw new Error(`orders:create: ${r.error}`);
      return r.data;
    };
    const live = async (orderId, kind) => (await tasksOf(admin, orderId)).filter((t) => t.kind === kind && t.status !== 'failed');
    const assign = async (taskId, riderId, who = admin) => { const a = await raw(who.sock, 'logistics:assign', { taskId, riderId }); if (!a.ok) throw new Error(`assign: ${a.error}`); return a; };
    const move = (taskId, status, extra = {}) => req(rider.sock, 'delivery:updateStatus', { taskId, status, ...extra });
    const trace = async (sock, body) => raw(sock, 'trace:list', { limit: 200, ...body });
    const types = (r) => (r.data?.items ?? []).map((i) => i.type);
    const position = (lat, lng) => raw(rider.sock, 'rider:position', { lat, lng });

    // ── 1. Position ─────────────────────────────────────────────────────────────────────────────────────────────────
    section('rider:position needs a shift, is throttled, and works with no task open');
    const shift0 = (await raw(rider.sock, 'shift:mine')).data;
    if (shift0?.status !== 'off') await raw(rider.sock, 'shift:clockOut');
    let p = await position(-4.31, 15.31);
    ok(p.ok && p.data.recorded === false && p.data.reason === 'off_shift', 'off shift: nothing is kept, and it is not an error', JSON.stringify(p));
    p = await position(95, 15.31);
    ok(p.ok && p.data.recorded === false, 'a position outside the globe is not kept', JSON.stringify(p));
    ok((await raw(cust.sock, 'rider:position', { lat: -4.3, lng: 15.3 })).ok === false, 'a customer cannot report a rider position');
    ok((await raw(admin.sock, 'rider:position', { lat: -4.3, lng: 15.3 })).ok === false, 'an admin cannot either');
    await raw(rider.sock, 'shift:clockIn');
    p = await position(-4.3100, 15.3100);
    ok(p.ok && p.data.recorded === true, 'clocked in, with no task open: the position is kept', JSON.stringify(p));
    p = await position(-4.31001, 15.3100);
    ok(p.ok && p.data.recorded === false && p.data.reason === 'throttled', 'a second report 1 metre later, at once: not written (15 s / 30 m)', JSON.stringify(p));
    p = await position(-4.3110, 15.3100);
    ok(p.ok && p.data.recorded === true, 'a move of about 110 m is written straight away', JSON.stringify(p));
    await raw(rider.sock, 'shift:breakStart');
    await sleep(100);
    p = await position(-4.3200, 15.3100);
    ok(p.ok && p.data.recorded === false && p.data.reason === 'break', 'on a break: not kept', JSON.stringify(p));
    await raw(rider.sock, 'shift:breakEnd');
    const seenAt = async () => ((await raw(manager.sock, 'warehouse:riders')).data ?? []).find((r) => r.id === rider.user.id);
    const first = await seenAt();
    ok(first?.lastLat === -4.311 && first?.lastLng === 15.31 && !!first?.lastPositionAt, 'the warehouse sees the rider\'s last position and its time (warehouse:riders)', JSON.stringify(first));

    // ── 2. Order A: hand-over, pickup, scan-in, delivery ───────────────────────────────────────────────────────────
    section('Order A (two boxes): assign, take over, pickup, on the road, scanned in, delivery handed over');
    const A = await place();
    const pickup = await until(async () => (await live(A.id, 'pickup'))[0]);
    ok(!!pickup, 'order A has a pickup leg');
    const ready = await raw(shop.sock, 'orders:sellerReady', { orderId: A.id, boxCount: 2 });
    ok(ready.ok && ready.data.labels?.length === 2, 'the seller marks it ready with two boxes', ready.error ?? '');
    const codes = (ready.data?.labels ?? []).map((l) => l.code).sort();

    await assign(pickup.id, rider2.id);
    await assign(pickup.id, rider.user.id, manager); // taken over by the first rider, by the warehouse manager
    // The rider's last position is fresh (reported above); make it the one at the pickup.
    await position(-4.3031, 15.3033); // ~900 m from the last: written
    const second = await seenAt();
    ok(second?.lastLat === -4.3031 && new Date(second.lastPositionAt) > new Date(first.lastPositionAt), 'the position and its time moved on', JSON.stringify(second));
    await move(pickup.id, 'picked_up');
    await move(pickup.id, 'in_transit');
    const scanned = await raw(operator.sock, 'logistics:scanIn', { taskId: pickup.id });
    await req(operator.sock, 'logistics:scanIn', { taskId: pickup.id });
    ok(scanned.ok !== undefined, 'the operator scans the parcel in');

    let t = await trace(admin.sock, { taskId: pickup.id });
    ok(t.ok && types(t).join() === 'assigned,unassigned,assigned,picked_up,in_transit,scanned_in', 'the pickup trace: given, taken off, given again, picked up, on the way, scanned in (one row each)', types(t).join() || t.error);
    const items = t.data?.items ?? [];
    ok(items[0]?.riderId === rider2.id && items[1]?.riderId === rider2.id && items[1]?.nextRiderId === rider.user.id && items[2]?.riderId === rider.user.id, 'the first rider lost it, naming the next; the second got it');
    ok(items[2]?.actorRole === 'warehouse_staff' && items[2]?.actorName === manager.user.name && items[0]?.actorRole === 'admin', 'who acted is recorded (admin, then the manager)', JSON.stringify([items[0]?.actorRole, items[2]?.actorRole, items[2]?.actorName]));
    ok(items[3]?.actorRole === 'rider' && items[3]?.actorId === rider.user.id, 'the rider\'s own moves are recorded as the rider');
    ok(items[5]?.actorRole === 'warehouse_staff' && items[5]?.riderId === rider.user.id, 'the scan-in is by the operator and names the rider who brought it');
    ok(items.every((i) => i.parcelCount === 2 && [...i.parcelIds].sort().join() === codes.join()), 'every row carries the two box labels', JSON.stringify(items.map((i) => i.parcelCount)));
    ok(items.slice(3, 5).every((i) => i.lat === -4.3031 && i.lng === 15.3033) && items[0].lat === null, 'the rider\'s moves carry their last position; the desk\'s hand-over does not', JSON.stringify(items.map((i) => [i.lat, i.lng])));
    ok(items.every((i, k) => k === 0 || new Date(i.at) >= new Date(items[k - 1].at)), 'rows are in time order');
    ok(items.every((i) => i.orderReference === A.reference && i.kind === 'pickup' && i.hubId), 'each row names the order, the leg and the warehouse');

    const delivery = await until(async () => (await live(A.id, 'delivery'))[0]);
    ok(!!delivery, 'the delivery leg appeared after the scan-in');
    await assign(delivery.id, rider.user.id, manager);
    await move(delivery.id, 'picked_up');
    await move(delivery.id, 'in_transit');
    const handed = await move(delivery.id, 'delivered');
    ok(handed.ok, 'the rider hands the parcel over', handed.error ?? '');
    const again = await move(delivery.id, 'delivered');
    t = await trace(admin.sock, { taskId: delivery.id });
    ok(again.ok && types(t).join() === 'assigned,picked_up,in_transit,delivered', 'the delivery trace; a repeated tap writes nothing', types(t).join() || t.error);
    ok((t.data?.items ?? []).every((i) => i.parcelCount === 2), 'the delivery carries the same two boxes');

    // ── 3. Order B: a failed attempt ───────────────────────────────────────────────────────────────────────────────
    section('Order B: a failed attempt, then a clean retry');
    const B = await place();
    const pickupB = await until(async () => (await live(B.id, 'pickup'))[0]);
    await raw(shop.sock, 'orders:sellerReady', { orderId: B.id, boxCount: 1 });
    await assign(pickupB.id, rider.user.id);
    await move(pickupB.id, 'picked_up');
    await req(operator.sock, 'logistics:scanIn', { taskId: pickupB.id });
    const deliveryB = await until(async () => (await live(B.id, 'delivery'))[0]);
    await assign(deliveryB.id, rider.user.id);
    await move(deliveryB.id, 'picked_up');
    await move(deliveryB.id, 'in_transit');
    const failed = await move(deliveryB.id, 'failed', { reason: 'Customer not reachable' });
    ok(failed.ok, 'the rider reports a failed attempt', failed.error ?? '');
    t = await trace(admin.sock, { taskId: deliveryB.id });
    const fr = (t.data?.items ?? []).find((i) => i.type === 'failed');
    ok(types(t).join() === 'assigned,picked_up,in_transit,failed' && fr?.reason === 'Customer not reachable' && fr?.actorRole === 'rider' && fr?.parcelCount === 1, 'the failed attempt: one row, with the reason, by the rider, one parcel', types(t).join() || t.error);
    const retry = await until(async () => (await tasksOf(admin, B.id)).find((x) => x.kind === 'delivery' && x.status === 'unassigned' && x.id !== deliveryB.id));
    ok(!!retry, 'the retry is a new leg');
    t = retry ? await trace(admin.sock, { taskId: retry.id }) : { ok: false };
    ok(t.ok && (t.data?.items ?? []).length === 0, 'the new leg starts with no history of its own');

    // ── 4. Reading ─────────────────────────────────────────────────────────────────────────────────────────────────
    section('Reading: order, rider over a period, cursor pages, scope');
    t = await trace(admin.sock, { orderId: A.id });
    ok(t.ok && new Set((t.data.items ?? []).map((i) => i.kind)).size === 2 && t.data.items.length === 10, 'the order trace holds both legs (6 + 4 rows)', `${t.data?.items?.length} ${t.error ?? ''}`);
    t = await trace(manager.sock, { orderId: A.id });
    ok(t.ok && t.data.items.length === 10, 'the warehouse manager of the order\'s warehouse reads it too');
    t = await trace(limete.sock, { orderId: A.id });
    ok(t.ok && t.data.items.length === 0, 'another warehouse sees nothing of this order', t.error ?? `${t.data?.items?.length}`);
    t = await trace(limete.sock, { taskId: pickup.id });
    ok(!t.ok && /another warehouse/.test(t.error ?? ''), 'and is refused the task by name', t.error ?? 'was allowed');
    t = await trace(shop.sock, { orderId: A.id });
    ok(!t.ok, 'a seller cannot read the ledger', t.error ?? 'was allowed');
    t = await trace(cust.sock, { orderId: A.id });
    ok(!t.ok, 'neither can the customer', t.error ?? 'was allowed');
    t = await trace(admin.sock, {});
    ok(!t.ok && /Choose a task, an order or a rider/.test(t.error ?? ''), 'a request that names nothing is refused', t.error ?? '');

    const period = { riderId: rider.user.id, from: days(-1), to: days(1) };
    t = await trace(operator.sock, period);
    ok(!t.ok && /supervisors and managers/.test(t.error ?? ''), 'an operator cannot read a rider\'s history', t.error ?? 'was allowed');
    t = await trace(limete.sock, period);
    ok(!t.ok && /another warehouse/.test(t.error ?? ''), 'a supervisor of another warehouse cannot', t.error ?? 'was allowed');
    t = await trace(manager.sock, period);
    ok(t.ok && t.data.items.length >= 14, 'the manager reads the rider over a period', `${t.data?.items?.length} ${t.error ?? ''}`);
    const all = t.data?.items ?? [];
    ok(all.every((i) => i.riderId === rider.user.id) && all.every((i, k) => k === 0 || new Date(i.at) <= new Date(all[k - 1].at)), 'only that rider, newest first');
    const seen = [];
    let cursor = null;
    let pages = 0;
    do {
      const pg = await trace(admin.sock, { ...period, limit: 4, cursor });
      seen.push(...(pg.data?.items ?? []).map((i) => i.id));
      cursor = pg.data?.nextCursor ?? null;
      pages++;
    } while (cursor && pages < 30);
    ok(seen.join() === all.map((i) => i.id).join() && pages === Math.ceil(all.length / 4), `pages of 4 join up with no repeat (${pages} pages)`, `${seen.length}/${all.length}`);
    t = await trace(admin.sock, { ...period, types: ['failed'] });
    ok(t.ok && types(t).length >= 1 && types(t).every((x) => x === 'failed'), 'only some types');
    t = await trace(admin.sock, { riderId: rider.user.id, from: '2020-01-01', to: '2020-01-02' });
    ok(t.ok && t.data.items.length === 0, 'a period with nothing in it is empty');
    t = await trace(admin.sock, { riderId: rider.user.id });
    ok(!t.ok && /Choose a period/.test(t.error ?? ''), 'a rider with no period is refused', t.error ?? '');

    const mine = await raw(rider.sock, 'rider:history', { types: ['picked_up', 'delivered', 'scanned_in', 'failed'], limit: 100 });
    ok(mine.ok && mine.data.items.every((i) => i.riderId === rider.user.id) && !types(mine).includes('assigned'), 'rider:history holds the rider\'s own work rows only', mine.error ?? '');
    ok(types(mine).filter((x) => x === 'delivered').length >= 1 && types(mine).filter((x) => x === 'failed').length >= 1, 'with their delivery and their failed attempt');
    ok(!(await raw(manager.sock, 'rider:history', {})).ok, 'staff have no rider:history');
    const hist2 = await raw(rider.sock, 'rider:history', { from: days(-3), to: days(-2) });
    ok(hist2.ok && hist2.data.items.length === 0, 'rider:history honours the period');
    const other = await login('rider.limete@somba.app');
    const theirs = await raw(other.sock, 'rider:history', {});
    ok(theirs.ok && theirs.data.items.every((i) => i.riderId === other.user.id) && !theirs.data.items.some((i) => i.orderReference === A.reference), 'another rider never sees these rows');

    // ── 5. CSV ─────────────────────────────────────────────────────────────────────────────────────────────────────
    section('CSV export of a rider and period');
    let csv = await raw(manager.sock, 'trace:export', { ...period, locale: 'fr' });
    ok(csv.ok && /^trace-.*\.csv$/.test(csv.data.filename) && csv.data.rows === all.length && csv.data.truncated === false, 'the manager exports the period', csv.error ?? JSON.stringify(csv.data && { f: csv.data.filename, r: csv.data.rows }));
    const lines = (csv.data?.csv ?? '').replace(/^﻿/, '').trim().split('\r\n');
    ok(lines[0].startsWith('Heure (UTC),Livreur,Commande') && lines.length === all.length + 1, 'French headings, one line per row', lines[0]);
    ok(lines.some((l) => l.includes('Tentative échouée') && l.includes('Customer not reachable')) && lines.some((l) => l.includes('Scannée à l’entrepôt')), 'events in French, the rider\'s own words kept');
    csv = await raw(admin.sock, 'trace:export', { ...period, locale: 'en' });
    ok(csv.ok && csv.data.csv.includes('Failed attempt') && csv.data.csv.includes(A.reference), 'English export names the order and the event');
    ok(!(await raw(operator.sock, 'trace:export', period)).ok && !(await raw(limete.sock, 'trace:export', period)).ok && !(await raw(cust.sock, 'trace:export', period)).ok, 'an operator, another warehouse and a customer cannot export');

    // ── 6. The ledger agrees with the tasks ────────────────────────────────────────────────────────────────────────
    section('Every task row has its ledger rows (nothing missing, nothing twice)');
    const everything = await trace(admin.sock, { riderId: rider.user.id, from: days(-1), to: days(1), limit: 200 });
    const tasks = (await tasksOf(admin, A.id)).concat(await tasksOf(admin, B.id));
    let bad = 0;
    for (const task of tasks) {
      const rows = (await trace(admin.sock, { taskId: task.id })).data?.items ?? [];
      const n = (ty) => rows.filter((r) => r.type === ty).length;
      const want = {
        picked_up: task.pickedUpAt ? 1 : 0,
        delivered: task.status === 'delivered' && ['delivery', 'express'].includes(task.kind) ? 1 : 0,
        scanned_in: task.status === 'delivered' && ['pickup', 'transfer'].includes(task.kind) ? 1 : 0,
        failed: task.status === 'failed' ? 1 : 0,
      };
      for (const [ty, w] of Object.entries(want)) if (n(ty) !== w) { bad++; console.log(`     ${task.kind} ${task.status}: ${ty} rows ${n(ty)} want ${w}`); }
      if (task.riderId && n('assigned') < 1) { bad++; console.log(`     ${task.kind}: rider but no assigned row`); }
    }
    ok(bad === 0 && tasks.length >= 5 && everything.ok, `${tasks.length} tasks: the ledger agrees with every status and time`);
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
