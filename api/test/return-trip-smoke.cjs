/* Return-trip pickups (R6 / T3), end to end on a RUNNING API seeded with `npm run seed` (throw-away database).
 *
 *   API_URL=http://localhost:3085 node test/return-trip-smoke.cjs
 *
 * Three throw-away riders of Entrepôt Kinshasa are clocked in at known places around one seller's pin (0.3 km, 0.5 km and 2.4 km away).
 * Phase 1, auto-assignment OFF: a rider finishes their last delivery; the ready pickups next to them are NOT given to anyone, they show
 * on `warehouse:pickupSuggestions` (who may read it), the assign modal (`logistics:riders`) shows distance, last seen, shift and bag,
 * and one click (the existing `logistics:assign`) gives one. Phase 2, rule `near_rider`: a rider finishing their last delivery gets the
 * ready pickup within the radius (one notice, EN and FR, traced as the auto-assignment), the farther rider does not; a new pickup waits
 * for "Package Ready" and then goes to the nearest rider on shift; the sweep changes nothing twice; nobody within the radius falls back
 * to the least busy rider; a full bag is never filled (nothing is assigned until there is room, then the sweep gives it out).
 * It switches settings for itself and puts them back.
 */
const { io } = require('socket.io-client');
const { kyc } = require('./kyc.cjs');
const { settlePassword } = require('./temp-password.cjs');
const { hubId: demoHubId, tasksOf } = require('./journey.cjs');
const API = process.env.API_URL ?? 'http://localhost:3085';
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
  const s = io(API, { auth: token ? { token } : {}, transports: ['websocket'], forceNew: true });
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
const until = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(150); } return null; };
const login = async (email, pw = PW) => {
  const r = await rest('/api/v1/auth/login', { email, password: pw });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status}`);
  return { token: r.json.accessToken, user: r.json.user, sock: await connect(r.json.accessToken) };
};
const register = async (label, role = 'customer') => {
  const r = await rest('/api/v1/auth/register', { email: `${label}${tag}@trip.test`, password: 'Trip-Pass-2026', name: `${label} user`, role });
  if (r.status !== 201) throw new Error(`register ${label}: ${r.status} ${JSON.stringify(r.json)}`);
  return { token: r.json.accessToken, user: r.json.user, sock: await connect(r.json.accessToken) };
};

const SELLER_PIN = { lat: -4.3031, lng: 15.3033 };
const north = (km) => ({ lat: SELLER_PIN.lat + km / 111.19, lng: SELLER_PIN.lng });
const KALAMU = { commune: 'Kalamu', pin: { lat: -4.3366, lng: 15.3175 } };
const addr = (p) => JSON.stringify({ line1: '1 Test Street', city: 'Kinshasa', phone: '+243 811 111 111', commune: p.commune, geo: p.pin });
const allDay = { workStart: '00:00', workEnd: '23:59', workDays: [1, 2, 3, 4, 5, 6, 7], timezone: 'UTC' };

(async () => {
  const admin = await login('admin@somba.app');
  const manager = await login('warehouse@somba.app'); // Entrepôt Kinshasa, manager
  const operator = await login('operator@somba.app'); // Entrepôt Kinshasa, operator
  const limete = await login('warehouse.limete@somba.app'); // another warehouse, supervisor
  const kin = await demoHubId(admin);
  const KEYS = ['productModeration', 'requireDeliveryCode', 'requireVerifiedForCheckout', 'expressDeliveryEnabled', 'requireParcelScan'];
  const was = Object.fromEntries(await Promise.all(KEYS.map(async (k) => [k, (await raw(admin.sock, 'settings:get')).data?.[k]])));
  const set = (key, value) => raw(admin.sock, 'settings:set', { key, value: String(value) });
  for (const [k, v] of Object.entries({ productModeration: 'false', requireDeliveryCode: 'false', requireVerifiedForCheckout: 'false', expressDeliveryEnabled: 'false', requireParcelScan: 'false' })) await set(k, v);
  const hubWas = (await raw(manager.sock, 'hubSettings:get')).data;
  const hub = (patch) => raw(admin.sock, 'hubSettings:update', { hubId: kin, ...patch });
  // The demo rider of this warehouse is switched off while the smoke runs, so the least-busy fallback only ever sees the three riders below.
  const demoRider = ((await raw(manager.sock, 'warehouse:riders')).data ?? []).find((r) => r.name === 'Jean Rider');
  if (demoRider) await raw(admin.sock, 'staff:setActive', { userId: demoRider.id, active: false });
  const restore = async () => {
    if (demoRider) await raw(admin.sock, 'staff:setActive', { userId: demoRider.id, active: true });
    for (const [k, v] of Object.entries(was)) if (v !== undefined && v !== null) await set(k, v);
    if (hubWas) await hub({ workStart: hubWas.workStart, workEnd: hubWas.workEnd, workDays: hubWas.workDays, timezone: hubWas.timezone, autoAssign: hubWas.autoAssign, autoAssignRule: hubWas.autoAssignRule, returnTripRadiusKm: hubWas.returnTripRadiusKm, bagCapacity: hubWas.bagCapacity });
  };

  try {
    // ── setup: three riders, one seller, one customer ───────────────────────────────────────────────────────────
    const mkRider = async (label) => {
      const made = await raw(admin.sock, 'roles:createStaff', { email: `${label}${tag}@trip.test`, name: `Rider ${label}`, role: 'rider', phone: '+243800000003', hubId: kin });
      if (!made.ok) throw new Error(`createStaff ${label}: ${made.error}`);
      const pw = await settlePassword(API, made.data.email, made.data.tempPassword);
      const r = await login(made.data.email, pw);
      r.notices = [];
      r.sock.on('notification:new', (n) => r.notices.push(n));
      await raw(r.sock, 'shift:clockIn');
      return r;
    };
    const r1 = await mkRider('near');
    const r2 = await mkRider('far');
    const r3 = await mkRider('mid');
    const pos = (r, p) => raw(r.sock, 'rider:position', p);
    let p = await pos(r1, north(0.3));
    ok(p.ok && p.data.recorded === true, 'rider 1 is clocked in 0.3 km from the seller and shares their position', JSON.stringify(p));
    await pos(r2, north(2.4));
    await pos(r3, north(0.5));
    await hub({ ...allDay, autoAssign: false, autoAssignRule: 'least_busy', returnTripRadiusKm: 1, bagCapacity: { bicycle: 12 } });

    const mkShop = async (label, pin) => {
      const u = await register(label, 'seller');
      const store = (await raw(u.sock, 'sellers:register', kyc(`Trip Store ${label} ${tag}`))).data;
      await raw(admin.sock, 'sellers:setStatus', { id: store.id, status: 'approved' });
      await raw(u.sock, 'sellers:update', { pickupAddress: '14 Avenue du Commerce, Gombe', pickupLat: pin.lat, pickupLng: pin.lng });
      const prod = (await raw(u.sock, 'products:create', { name: `Trip lamp ${label} ${tag}`, price: 20, category: 'Electronics', stock: 200 })).data;
      return { ...u, store, prod };
    };
    const shop = await mkShop('tripshop', SELLER_PIN); // the riders are 0.3 / 0.5 / 2.4 km from this one
    const cust = await register('tripbuyer');
    const place = async (sh = shop) => {
      const r = await raw(cust.sock, 'orders:create', { items: [{ productId: sh.prod.id, qty: 1 }], paymentMethod: 'stripe_card', shippingAddress: addr(KALAMU) });
      if (!r.ok) throw new Error(`orders:create: ${r.error}`);
      return r.data;
    };
    const leg = async (orderId, kind) => (await tasksOf(admin, orderId)).filter((t) => t.kind === kind && t.status !== 'failed')[0] ?? null;
    const byId = async (orderId, kind) => leg(orderId, kind);
    const assign = async (taskId, riderId, who = admin) => { const a = await raw(who.sock, 'logistics:assign', { taskId, riderId }); if (!a.ok) throw new Error(`assign: ${a.error}`); return a; };
    const move = (rider, taskId, status) => raw(rider.sock, 'delivery:updateStatus', { taskId, status });
    /** A ready pickup waiting at the seller (one box). */
    const readyPickup = async (sh = shop) => {
      const o = await place(sh);
      const pk = await until(() => leg(o.id, 'pickup'));
      const r = await raw(sh.sock, 'orders:sellerReady', { orderId: o.id, boxCount: 1 });
      if (!r.ok) throw new Error(`sellerReady: ${r.error}`);
      return { order: o, task: pk };
    };
    /** An order walked to a delivery assigned to `rider`, collected and on the road. */
    const onTheRoad = async (rider) => {
      const o = await place();
      const pk = await until(() => leg(o.id, 'pickup'));
      await raw(shop.sock, 'orders:sellerReady', { orderId: o.id, boxCount: 1 });
      await assign(pk.id, rider.user.id);
      await move(rider, pk.id, 'picked_up');
      const s = await raw(admin.sock, 'logistics:scanIn', { taskId: pk.id });
      if (!s.ok) throw new Error(`scanIn: ${s.error}`);
      const d = await until(() => leg(o.id, 'delivery'));
      await assign(d.id, rider.user.id);
      await move(rider, d.id, 'picked_up');
      await move(rider, d.id, 'in_transit');
      return d;
    };
    const stateOf = async (orderId) => (await byId(orderId, 'pickup'));
    const noticesAbout = (r, re) => r.notices.filter((n) => re.test(n.body));

    // ── Phase 1: auto-assignment OFF: suggestions only ───────────────────────────────────────────────────────────
    section('Rule off: a rider finishing their last delivery is NOT given pickups; the desk is shown suggestions');
    const d1 = await onTheRoad(r1);
    const d2 = await onTheRoad(r1);
    const d3 = await onTheRoad(r3);
    const E = await readyPickup();
    const F = await readyPickup();
    ok((await stateOf(E.order.id)).status === 'unassigned' && (await stateOf(F.order.id)).status === 'unassigned', 'two ready pickups wait, unassigned, with auto-assignment off');
    ok(!!(await stateOf(E.order.id)).readyAt, 'the seller marking "package ready" stamped the pickup');
    await move(r1, d1.id, 'delivered');
    ok((await stateOf(E.order.id)).status === 'unassigned', 'rider 1 delivers one of two: nothing happens');
    const done = await move(r1, d2.id, 'delivered');
    ok(done.ok, 'rider 1 delivers their last customer leg', done.error ?? '');
    ok((await stateOf(E.order.id)).status === 'unassigned' && (await stateOf(F.order.id)).status === 'unassigned' && noticesAbout(r1, /near you/).length === 0, 'with the rule off nothing was added to their round and they were not told so');

    let s = await raw(manager.sock, 'warehouse:pickupSuggestions', { riderId: r1.user.id });
    const mine = s.data?.riders?.[0];
    ok(s.ok && s.data.radiusKm === 1 && s.data.rule === 'least_busy' && s.data.autoAssign === false && mine?.riderId === r1.user.id, 'the manager reads the suggestions for rider 1 (radius 1 km, rule least_busy)', s.error ?? JSON.stringify(s.data));
    const ids = (mine?.pickups ?? []).map((x) => x.taskId);
    ok(ids.includes(E.task.id) && ids.includes(F.task.id), 'both ready pickups are suggested');
    const sg = (mine?.pickups ?? []).find((x) => x.taskId === E.task.id);
    ok(sg && sg.km >= 0.2 && sg.km <= 0.4 && sg.boxes === 1 && sg.sellerName === `Trip Store tripshop ${tag}` && !!sg.readyAt && sg.orderReference === E.order.reference, 'each with km (about 0.3), boxes, seller and ready-since', JSON.stringify(sg));
    ok(mine?.bag === '0/12' && mine?.shift === 'on', 'and the rider\'s bag and shift', JSON.stringify([mine?.bag, mine?.shift]));
    s = await raw(manager.sock, 'warehouse:pickupSuggestions', {});
    const names = (s.data?.riders ?? []).map((r) => r.riderId);
    ok(names.includes(r1.user.id) && names.includes(r3.user.id) && !names.includes(r2.user.id), 'for every rider: the two near ones, not the one 2.4 km away', JSON.stringify(names));
    ok(!(await raw(operator.sock, 'warehouse:pickupSuggestions', {})).ok, 'an operator cannot read suggestions');
    s = await raw(limete.sock, 'warehouse:pickupSuggestions', { riderId: r1.user.id });
    ok(!s.ok && /another warehouse/.test(s.error ?? ''), 'a supervisor of another warehouse is refused for this rider', s.error ?? '');
    s = await raw(limete.sock, 'warehouse:pickupSuggestions', {});
    ok(s.ok && (s.data.riders ?? []).every((r) => ![r1.user.id, r2.user.id, r3.user.id].includes(r.riderId)), 'and sees only their own warehouse');
    ok(!(await raw(r1.sock, 'warehouse:pickupSuggestions', {})).ok && !(await raw(cust.sock, 'warehouse:pickupSuggestions', {})).ok && !(await raw(shop.sock, 'warehouse:pickupSuggestions', {})).ok, 'a rider, a customer and a seller cannot');
    s = await raw(admin.sock, 'warehouse:pickupSuggestions', { hubId: kin });
    ok(s.ok && s.data.hubId === kin, 'an operations admin can, naming the warehouse');

    section('The assign modal shows distance, last seen, shift and bag; one click assigns with the existing event');
    const modal = await raw(manager.sock, 'logistics:riders', { taskId: E.task.id });
    const row = (r) => (modal.data ?? []).find((x) => x.id === r.user.id);
    ok(modal.ok && row(r1) && row(r2) && row(r3), 'the three riders are listed', modal.error ?? '');
    ok(row(r1).onShift === true && row(r1).bag === '0/12' && row(r1).distanceKm >= 0.2 && row(r1).distanceKm <= 0.4 && row(r1).lastSeenSeconds >= 0 && row(r1).lastSeenSeconds < 600, 'rider 1: on shift, bag 0/12, about 0.3 km, seen minutes ago', JSON.stringify(row(r1)));
    ok(row(r2).distanceKm > 2.2 && row(r2).distanceKm < 2.6, 'rider 2 is about 2.4 km away', String(row(r2)?.distanceKm));
    const aw = await raw(manager.sock, 'warehouse:riders');
    ok((aw.data ?? []).find((x) => x.id === r1.user.id)?.bag === '0/12', 'the Riders page rows carry the bag too');
    const one = await raw(manager.sock, 'logistics:assign', { taskId: E.task.id, riderId: r1.user.id });
    ok(one.ok && one.data.riderId === r1.user.id && one.data.status === 'assigned', 'one click: the manager gives the pickup to rider 1', one.error ?? '');
    const asg = await raw(r1.sock, 'rider:assignment');
    ok(asg.ok && asg.data.bag?.load === 1 && asg.data.bag?.capacity === 12 && asg.data.bag?.label === '1/12', 'the rider app\'s bag reads 1/12', JSON.stringify(asg.data?.bag));
    const q = await raw(r1.sock, 'rider:tasks');
    ok(q.ok && Array.isArray(q.data) && q.data.every((t) => typeof t.boxes === 'number' && t.boxes >= 1), 'the rider queue is still a list and every leg says how many boxes it is', q.error ?? '');

    // ── Phase 2: near_rider ──────────────────────────────────────────────────────────────────────────────────────
    section('Rule near_rider: the last delivery adds the ready pickup within the radius, with one notice');
    ok((await hub({ autoAssign: true, autoAssignRule: 'near_rider' })).ok, 'the manager picks "nearest rider"');
    const before = (await tasksOf(admin, F.order.id)).length;
    await move(r3, d3.id, 'delivered');
    const gotF = await until(async () => ((await stateOf(F.order.id)).riderId === r3.user.id ? true : null));
    ok(!!gotF, 'rider 3 delivers their last leg: the ready pickup 0.5 km away is added to their round', JSON.stringify((await stateOf(F.order.id)).riderId));
    ok((await stateOf(F.order.id)).status === 'assigned' && (await tasksOf(admin, F.order.id)).length === before, 'it is a normal assignment of the same leg');
    const n3 = await until(() => noticesAbout(r3, /near you/)[0]);
    ok(n3 && n3.body === '1 pickup near you was added to your round' && n3.type === 'task', 'the rider is told once, in English', JSON.stringify(n3));
    ok(n3?.bodyFr === '1 enlèvement près de vous a été ajouté à votre tournée' && n3?.titleFr === 'Enlèvements près de vous', 'and in French', JSON.stringify([n3?.titleFr, n3?.bodyFr]));
    ok(noticesAbout(r3, /near you/).length === 1 && r3.notices.filter((n) => n.body.includes(F.order.reference)).length === 0, 'one notice for the batch (not one per leg)');
    ok((await stateOf(F.order.id)).riderId !== r2.user.id, 'the rider 2.4 km away was not chosen');
    const ledger = await raw(admin.sock, 'trace:list', { taskId: F.task.id });
    const assigned = (ledger.data?.items ?? []).filter((i) => i.type === 'assigned');
    ok(assigned.length === 1 && assigned[0].riderId === r3.user.id && assigned[0].actorId === 'system:auto-assign', 'the trace ledger holds the assignment, made by the auto-assignment', JSON.stringify(assigned.map((i) => [i.riderId, i.actorId])));
    let run = await raw(admin.sock, 'warehouseOps:runNow', { only: ['return_trip'] });
    ok(run.ok && run.data.returnTrip === 0, 'the sweep finds nothing left to add: a second look changes nothing', JSON.stringify(run.data));

    section('A new pickup waits for "Package Ready"; then it goes to a rider on shift next to it');
    const G0 = await place();
    await until(() => leg(G0.id, 'pickup'));
    await sleep(600);
    ok((await byId(G0.id, 'pickup')).status === 'unassigned', 'not ready yet: still unassigned (near_rider waits for the seller)');
    await raw(shop.sock, 'orders:sellerReady', { orderId: G0.id, boxCount: 1 });
    const g = await until(async () => { const t = await byId(G0.id, 'pickup'); return t.status === 'assigned' ? t : null; });
    ok(!!g && [r1.user.id, r3.user.id].includes(g.riderId), 'ready: given to a rider next to the seller (riders 1 and 3 already have a pickup there), not to rider 2 (2.4 km away)', JSON.stringify(g?.riderId));
    await raw(r1.sock, 'shift:clockOut');
    const J = await readyPickup();
    const j = await until(async () => { const t = await byId(J.order.id, 'pickup'); return t.status === 'assigned' ? t : null; });
    ok(j?.riderId === r3.user.id, 'rider 1 clocked out: the next pickup goes to the rider on shift next to it (rider 3)', JSON.stringify(j?.riderId));
    await raw(r1.sock, 'shift:clockIn');

    section('The nearest rider wins: a second seller 2 km further north is 0.4 km from rider 2 and 1.5 km or more from the others');
    const shop3 = await mkShop('tripshopb', north(2));
    const K = await readyPickup(shop3);
    const k = await until(async () => { const t = await byId(K.order.id, 'pickup'); return t.status === 'assigned' ? t : null; });
    ok(k?.riderId === r2.user.id, 'rider 2 (0.4 km, within the 1 km radius) gets it, not riders 1 and 3 (outside the radius)', JSON.stringify(k?.riderId));

    section('Nobody within the radius: the least busy rider, as before');
    const shop2 = await mkShop('tripshopc', north(9));
    await pos(r1, north(3.2));
    await pos(r2, north(3.6));
    await pos(r3, north(4.0));
    const L = await readyPickup(shop2);
    const l = await until(async () => { const t = await byId(L.order.id, 'pickup'); return t.status === 'assigned' ? t : null; });
    ok(!!l && [r1.user.id, r2.user.id].includes(l.riderId), 'all three are more than 1 km from this seller: one of the two with the fewest open tasks gets it (not rider 3, who has three)', JSON.stringify(l?.riderId));

    section('A full bag is never filled');
    for (const r of [r1, r2, r3]) {
      const v = await raw(admin.sock, 'riderCompliance:updateVehicle', { riderId: r.user.id, type: 'bicycle' });
      if (!v.ok) throw new Error(`vehicle: ${v.error}`);
    }
    ok((await hub({ bagCapacity: { bicycle: 1 } })).ok, 'bicycle bags hold 1 parcel in this warehouse for the test');
    const bag = async (r) => (await raw(r.sock, 'rider:assignment')).data?.bag;
    const bags = [await bag(r1), await bag(r2), await bag(r3)];
    ok(bags.every((b) => b?.capacity === 1 && b.load >= 1), 'every rider\'s bag has capacity 1 and holds at least one parcel: full', JSON.stringify(bags));
    const M = await readyPickup();
    await sleep(800);
    ok((await byId(M.order.id, 'pickup')).status === 'unassigned', 'every bag is full: the pickup stays unassigned for the desk');
    // R7 / F2: the same holds under least_busy (no leg kind is exempt): every bag is full, so the leg waits for the desk; the desk may still overfill by hand.
    ok((await hub({ autoAssignRule: 'least_busy' })).ok, 'rule switched to least_busy');
    const M2 = await readyPickup();
    await sleep(800);
    await raw(admin.sock, 'warehouseOps:runNow', { only: ['assign'] });
    ok((await byId(M2.order.id, 'pickup')).status === 'unassigned', 'least_busy with every bag full: the leg stays unassigned for the desk (no error)');
    const over = await raw(admin.sock, 'logistics:assign', { taskId: (await byId(M2.order.id, 'pickup')).id, riderId: r1.user.id });
    ok(over.ok && (await bag(r1)).load > 1, 'a person at the desk may still give it (over the bag, warned not blocked)', JSON.stringify([over.error, await bag(r1)]));
    await hub({ autoAssignRule: 'near_rider' });
    await hub({ bagCapacity: { bicycle: 12 } });
    run = await raw(admin.sock, 'warehouseOps:runNow', { only: ['return_trip', 'assign'] });
    const m = await byId(M.order.id, 'pickup');
    ok(run.ok && m.status === 'assigned' && [r1, r2, r3].some((r) => r.user.id === m.riderId), 'room again: the next sweep gives it out', JSON.stringify([run.data, m.status]));

    section('Settings: rule, radius and bag sizes validate');
    let h = await hub({ returnTripRadiusKm: 0.2 });
    ok(!h.ok && /radius/i.test(h.error ?? ''), 'a radius under 0.5 km is refused', h.error ?? '');
    h = await hub({ returnTripRadiusKm: 80 });
    ok(!h.ok, 'and over 50 km');
    h = await hub({ bagCapacity: { bicycle: 0 } });
    ok(!h.ok && /Bag capacity/.test(h.error ?? ''), 'a bag of 0 is refused', h.error ?? '');
    h = await hub({ bagCapacity: { boat: 5 } });
    ok(!h.ok, 'an unknown vehicle type is refused');
    h = await hub({ autoAssignRule: 'random' });
    ok(!h.ok, 'an unknown rule is refused');
    h = await raw(manager.sock, 'hubSettings:get');
    ok(h.ok && h.data.autoAssignRule === 'near_rider' && h.data.returnTripRadiusKm === 1 && h.data.bagCapacity.van === 200 && h.data.bagCapacity.bicycle === 12, 'the saved rule, radius and bag sizes read back (van 200 by default)', JSON.stringify(h.data));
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
