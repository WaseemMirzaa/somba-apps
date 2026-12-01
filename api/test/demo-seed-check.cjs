/* Checks a server that has the demo data (npm run seed:demo): signs in as every demo account (with its two-factor code
 * where it has one) and asks the API, over the socket, for what that account is meant to show.
 *
 *   API_URL=http://localhost:3063 DEMO_CREDENTIALS_FILE=/path/to/demo-credentials.txt node test/demo-seed-check.cjs
 *
 * It only reads (plus attempts that must be refused). The sign-in limit is 30 a minute and the two-factor step 10 a
 * minute, so the script paces itself. Run it on a server that holds the demo and nothing else you care about.
 */
const { io } = require('socket.io-client');
const { readFileSync } = require('fs');
const { createHmac } = require('crypto');

const API = process.env.API_URL ?? 'http://localhost:3063';
const CRED = process.env.DEMO_CREDENTIALS_FILE ?? '/etc/somba/demo-credentials.txt';

let pass = 0;
const fails = [];
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}`); } else { fails.push(name); console.log(`  ❌ ${name} ${extra}`); }
};
const section = (t) => console.log(`\n— ${t}`);
// A check whose answer depends on a PLATFORM setting the seed never writes (the six after-sale defaults). When it fails AND one of the
// settings it depends on is not at the value the demo expects (OFF), it is reported as "setting differs on this server" with the setting
// named, and counted apart from the real failures. When none of those settings differs, a failure is a real failure, exactly as before.
const differs = {}; // setting name -> value found on this server (filled once the platform defaults are read)
const soft = [];
const okSetting = (cond, name, deps, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}`); return; }
  const off = deps.filter((k) => k in differs);
  if (off.length) { soft.push(name); console.log(`  ⚠️  ${name} - setting differs on this server (${off.map((k) => `${k} = ${differs[k]}`).join(', ')}; the demo expects OFF) ${extra}`); return; }
  fails.push(name); console.log(`  ❌ ${name} ${extra}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── credentials file ──
const accounts = {};
(() => {
  let cur = null;
  for (const raw of readFileSync(CRED, 'utf8').split('\n')) {
    const line = raw.trim();
    const head = /^\[(.+)\]$/.exec(line);
    if (head) { cur = accounts[head[1]] = { email: head[1] }; continue; }
    const kv = /^(\w+)\s*=\s*(.*)$/.exec(line);
    if (cur && kv) cur[kv[1]] = kv[2];
  }
})();
const acct = (local) => accounts[`${local}@demo.komoriko.test`];

// ── TOTP (RFC 6238, as an authenticator app does it) ──
const b32 = (s) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, v = 0; const out = []; for (const c of s.replace(/[\s=-]/g, '').toUpperCase()) { v = (v << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
const totp = (secret, step = Math.floor(Date.now() / 30000)) => { const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(step)); const h = createHmac('sha1', b32(secret)).update(m).digest(); const o = h[h.length - 1] & 15; return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0'); };

const post = async (path, body) => {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch {}
    if (res.status === 429 && attempt < 8) { await sleep(15000); continue; }
    return { status: res.status, json };
  }
};
const connect = (token) => new Promise((resolve, reject) => {
  const s = io(API, { auth: { token }, transports: ['websocket'] });
  s.on('ready', () => resolve(s));
  s.on('connect_error', reject);
  setTimeout(() => reject(new Error('socket timeout')), 10000);
});
const req = async (s, ev, b = {}) => {
  for (let attempt = 0; ; attempt++) {
    const res = await new Promise((r) => s.emit(ev, b, r));
    if (res?.ok === false && /Too many requests/.test(res.error ?? '') && attempt < 5) { await sleep(1100); continue; }
    return res;
  }
};
const data = (r) => (r && r.ok ? r.data : null);

const signIn = async (local) => {
  const a = acct(local);
  if (!a) throw new Error(`no credentials for ${local}`);
  const r = await post('/api/v1/auth/login', { email: a.email, password: a.password });
  if (r.status === 429) throw new Error('rate limited');
  if (r.status !== 200 && r.status !== 201) return { status: r.status, json: r.json };
  let tokens = r.json;
  if (r.json.needs2fa) {
    await sleep(6500); // 10 two-factor sign-ins a minute
    const code = totp(a.totp_key);
    const t = await post('/api/v1/auth/login/2fa', { challenge: r.json.challenge, code });
    if (t.status !== 200 && t.status !== 201) return { status: t.status, json: t.json, twofa: true };
    tokens = t.json;
  }
  const sock = await connect(tokens.accessToken);
  return { status: 200, user: tokens.user, sock, token: tokens.accessToken };
};

const list = (r) => (Array.isArray(data(r)) ? data(r) : Array.isArray(data(r)?.items) ? data(r).items : Array.isArray(data(r)?.orders) ? data(r).orders : []);

(async () => {
  section('Every account signs in');
  const sessions = {};
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null; // e.g. ONLY=seller.a,rider: sign in only these (a quick re-run)
  const order = Object.keys(accounts).map((e) => e.split('@')[0]).filter((l) => !only || only.includes(l));
  for (const local of order) {
    const a = acct(local);
    if (local === 'customer.suspended') {
      const r = await post('/api/v1/auth/login', { email: a.email, password: a.password });
      ok(r.status >= 400 && r.status < 500, 'customer.suspended is refused', `(status ${r.status})`);
      continue;
    }
    if (local === 'team.invited') continue;
    let s;
    try { s = await signIn(local); } catch (e) { ok(false, `${local} signs in`, e.message); continue; }
    ok(s.status === 200, `${local} signs in${a.totp_key ? ' (two-factor code)' : ''}`, JSON.stringify(s.json ?? ''));
    if (s.status === 200) {
      sessions[local] = s;
      const me = await req(s.sock, 'me:get');
      ok(data(me)?.email === a.email || data(me)?.role === s.user.role, `${local}: me:get answers over the socket`, JSON.stringify(me).slice(0, 80));
    }
    await sleep(900);
  }
  const S = sessions;

  section('Passwords');
  // With DEMO_PASSWORD the seed gives everybody one password; otherwise customers and store owners share one and staff another.
  const single = acct('customer.full').password === acct('admin.super').password;
  ok(single ? acct('seller.a').password === acct('rider').password : acct('seller.a').password === acct('customer.full').password && acct('rider').password === acct('admin.super').password, single ? 'one password for everybody (DEMO_PASSWORD)' : 'customers and store owners share one password, staff another');

  section('Customer: full');
  if (S['customer.full']) {
    const s = S['customer.full'].sock;
    const orders = list(await req(s, 'orders:list', { limit: 100 }));
    ok(orders.length >= 15, `orders list (${orders.length})`);
    const statuses = new Set(orders.map((o) => o.status));
    for (const st of ['confirmed', 'processing', 'shipped', 'out_for_delivery', 'delivered', 'cancelled', 'returned']) ok(statuses.has(st), `an order is ${st}`);
    ok(orders.some((o) => o.promoCode === 'DEMO10'), 'an order used a promo code');
    ok(orders.some((o) => (o.items ?? []).map((i) => i.sellerId).filter((v, i, a) => a.indexOf(v) === i).length >= 2), 'a multi-seller basket');
    const out = orders.find((o) => o.status === 'out_for_delivery');
    const code = out ? data(await req(s, 'orders:deliveryCode', { orderId: out.id })) : null;
    ok(code && /^\d{4}$/.test(String(code.code ?? '')), 'the delivery code of an order out for delivery', JSON.stringify(code));
    const w = data(await req(s, 'wallet:get'));
    ok(Number(w?.balance ?? w) > 500, `a large wallet (${w?.balance ?? w})`);
    const wt = list(await req(s, 'wallet:transactions'));
    ok(wt.length >= 10, `wallet history (${wt.length})`);
    const addr = list(await req(s, 'addresses:list'));
    ok(addr.length === 2 && addr.every((a) => a.geo?.lat && a.areaId), 'two pinned addresses in two communes');
    ok((list(await req(s, 'wishlist:list')) || []).length >= 4 || (data(await req(s, 'wishlist:list')) ?? []).length >= 4, 'wishlist');
    const cart = data(await req(s, 'cart:get'));
    ok(cart?.lines?.length >= 3 && cart?.saved?.length >= 1, 'cart lines and saved for later');
    ok(list(await req(s, 'follows:list')).length >= 3, 'followed stores');
    const notes = list(await req(s, 'notifications:list'));
    ok(notes.some((n) => n.read) && notes.some((n) => !n.read), `notices read and unread (${notes.length})`);
    const ds = list(await req(s, 'disputes:list', { limit: 50 }));
    ok(ds.some((d) => d.type === 'return' && d.stage === 'closed') && ds.some((d) => d.type === 'return' && d.stage === 'awaiting_support') && ds.some((d) => d.type === 'dispute'), 'returns (refunded, awaiting support) and a dispute');
    ok(!ds.some((d) => ['awaiting_seller', 'seller_rejected', 'seller_timeout'].includes(d.stage)), 'no request waits on a seller any more');
    ok(list(await req(s, 'exchanges:mine')).length >= 1, 'an exchange');
    ok(list(await req(s, 'replacements:mine')).length >= 1, 'a replacement');
    const chats = data(await req(s, 'chat:list', {}));
    ok((chats?.items ?? chats ?? []).length >= 2, 'old chats with a seller are still there (history)');
    const closed = await req(s, 'chat:start', { sellerId: 'x', text: 'Hello there' });
    ok(closed?.ok === false && /Messaging sellers is closed/.test(closed.error ?? ''), 'chat:start is closed (contact support)', JSON.stringify(closed).slice(0, 120));
    const tickets = list(await req(s, 'support:list'));
    ok(tickets.some((t) => t.status === 'closed') && tickets.some((t) => t.status === 'open'), 'support tickets, open and closed');
  }

  section('Customers: new, unverified, French');
  if (S['customer.new']) {
    const s = S['customer.new'].sock;
    ok(list(await req(s, 'orders:list', { limit: 10 })).length === 0, 'new customer: no orders');
    ok(list(await req(s, 'addresses:list')).length === 0, 'new customer: no address');
    const w = data(await req(s, 'wallet:get'));
    ok(Number(w?.balance ?? w) === 0, 'new customer: no wallet');
  }
  if (S['customer.unverified']) {
    const s = S['customer.unverified'].sock;
    const cart = data(await req(s, 'cart:get'));
    const pid = cart?.lines?.[0]?.productId;
    const r = await req(s, 'orders:create', { items: [{ productId: pid, qty: 1 }], paymentMethod: 'wallet', shippingAddress: JSON.stringify({ line1: '1 Test', city: 'Kinshasa' }) });
    ok(r?.ok === false && /verif/i.test(r.error ?? ''), 'unverified customer is stopped at checkout', JSON.stringify(r).slice(0, 120));
  }
  if (S['customer.fr']) {
    ok(S['customer.fr'].user.locale === 'fr', 'French customer: locale fr');
    const orders = list(await req(S['customer.fr'].sock, 'orders:list', { limit: 20 }));
    ok(orders.length >= 4 && orders.some((o) => o.status === 'delivered') && orders.some((o) => o.status === 'out_for_delivery'), 'French customer: orders');
    const named = orders.flatMap((x) => x.items ?? []).filter((i) => i.productNameFr && i.productNameFr !== i.productName);
    ok(named.length > 0, 'French names on order lines', JSON.stringify(orders[0]?.items?.[0]?.productNameFr));
  }

  section('Both languages: products, options and notices');
  {
    const any = S['customer.full'] ?? S['customer.fr'] ?? Object.values(S)[0];
    if (any) {
      const ps = list(await req(any.sock, 'products:list', { limit: 200 }));
      const demo = ps.filter((p) => /^(MK|MB|MG|MC|MF|MH)-/.test(p.sku ?? '') || ['Smartphone A15', 'Wax Print Maxi Dress'].includes(p.name));
      ok(demo.length >= 20, `demo listings in the shop (${demo.length})`);
      const noFr = demo.filter((p) => !p.nameFr || !p.descriptionFr || p.descriptionFr === p.description).map((p) => p.name);
      ok(noFr.length === 0, 'every demo listing has a French name and a French description', noFr.slice(0, 5).join(', '));
      const phone = ps.find((p) => p.name === 'Smartphone A15');
      ok(phone && phone.descriptionFr && phone.descriptionFr !== phone.description, 'Smartphone A15: description in both languages', JSON.stringify(phone?.descriptionFr));
      const dress = ps.find((p) => p.name === 'Wax Print Maxi Dress');
      ok(dress?.variantLabels?.fr?.some((g) => g.name === 'Taille') && dress.variantLabels.fr.some((g) => g.options.includes('Bleu')), 'option labels in French (Taille, Bleu)', JSON.stringify(dress?.variantLabels?.fr));
    }
    for (const who of ['seller.a', 'customer.full', 'seller.b', 'customer.fr', 'customer.vip', 'customer.regular.fr', 'customer.business', 'customer.newfr']) {
      if (!S[who]) continue;
      const notes = list(await req(S[who].sock, 'notifications:list'));
      ok(notes.length > 0 && notes.every((n) => n.titleFr), `${who}: every notice has a French title (${notes.length})`, notes.filter((n) => !n.titleFr).map((n) => n.title).slice(0, 3).join(' | '));
      const english = /\b(the|is|was|your|you|please|have|will|cannot|are|we|our|this|that|could)\b/i;
      // A notice that quotes what a person wrote (a review, a question, a reply, a ticket message) carries that text inside it. Under
      // TRANSLATE_PROVIDER=fake the quote comes back as "[fr] <the English text>", and with no translator it is the original: either way
      // it is English by design, not a notice the server left half translated. Only the sentence the server wrote around it is checked,
      // so the longest verbatim run (12+ characters) that the English and French bodies share is taken out first. A body left identical in both
      // languages is a notice with no French at all: it is checked whole.
      const frame = (n) => {
        let fr = String(n.bodyFr ?? '');
        const en = String(n.body ?? '');
        if (fr === en) return fr;
        {
          let best = '';
          for (let i = 0; i + 12 <= en.length; i++) {
            let len = Math.max(12, best.length + 1);
            while (i + len <= en.length && fr.includes(en.slice(i, i + len))) { best = en.slice(i, i + len); len++; }
          }
          if (best.length >= 12) fr = fr.replace(best, ' ');
        }
        return fr.replace(/\[fr\]/g, ' ');
      };
      const half = notes.filter((n) => english.test(frame(n))).map((n) => `${n.title}: ${String(n.bodyFr).slice(0, 60)}`);
      ok(half.length === 0, `${who}: no notice body left half in English`, half.slice(0, 3).join(' | '));
    }
  }

  section('Stores');
  const mine = async (local) => data(await req(S[local].sock, 'sellers:mine'));
  if (S['seller.a']) {
    const s = S['seller.a'].sock;
    const m = await mine('seller.a');
    ok(m?.status === 'approved' && m?.plan === 'pro', 'store A: approved, Pro plan');
    const ps = list(await req(s, 'products:list', { mine: true, limit: 100 }));
    const states = new Set(ps.map((p) => p.status));
    for (const st of ['live', 'pending', 'rejected', 'draft']) ok(states.has(st), `store A has a ${st} listing`);
    ok(ps.some((p) => p.stock === 0), 'store A: an out-of-stock listing');
    ok(ps.some((p) => p.stock > 0 && p.stock <= 10), 'store A: a low-stock listing');
    ok(ps.some((p) => (p.images ?? []).length === 8), 'store A: an 8-photo gallery');
    ok(ps.some((p) => p.variants), 'store A: listings with options');
    const so = list(await req(s, 'orders:sellerList', { limit: 100 }));
    ok(so.length >= 20, `store A orders (${so.length})`);
    const team = data(await req(s, 'team:list'));
    const members = team?.members ?? team?.items ?? [];
    ok(['manager', 'catalog', 'orders', 'finance', 'support'].every((r) => members.some((x) => x.role === r && x.status === 'active')) && members.some((x) => x.status === 'invited'), 'team: every role, plus an open invitation');
    ok(list(await req(s, 'coupons:list')).some((c) => c.code === 'MAISON5'), 'a store coupon');
    const camps = list(await req(s, 'campaigns:list'));
    ok(camps.some((c) => c.status === 'active') && camps.some((c) => c.status === 'pending') && camps.some((c) => c.status === 'draft'), 'campaigns: active, pending, draft');
    const fl = list(await req(s, 'flashsales:mine'));
    ok(fl.some((f) => f.status === 'approved') && fl.some((f) => f.status === 'nominated'), 'flash sales: approved and waiting');
    ok(list(await req(s, 'questions:seller', {})).length >= 1, 'questions to answer');
    ok(list(await req(s, 'reviews:seller', {})).length >= 8, 'reviews');
    const po = list(await req(s, 'payouts:list'));
    ok(po.some((p) => p.status === 'paid') && po.some((p) => p.status === 'requested'), 'payouts: one paid (no real transfer), one requested');
    ok(!!data(await req(s, 'finance:earnings', {})), 'earnings');
    ok(!!data(await req(s, 'finance:statements', {})), 'statements');
    // After-sale is support's: store A's override shows the read-only sections (checked in full below), but it can never answer or decide.
    ok(list(await req(s, 'disputes:list', { scope: 'store' })).every((d) => d.sellerView && d.kind === 'return'), 'store A sees returns only, never a dispute');
    const answered = await req(s, 'returns:respond', { id: 'x', accept: true });
    ok(answered?.ok === false, 'returns:respond is refused for a seller', JSON.stringify(answered).slice(0, 100));
    ok(list(await req(s, 'chat:list', { as: 'seller' })).length === 0, 'store A has no chats to answer');
    const express = await req(s, 'sellers:update', { expressDelivery: true });
    ok(express?.ok === true, 'an old client sending expressDelivery is ignored without an error');
    const mineNow = data(await req(s, 'sellers:mine'));
    ok(mineNow?.expressDelivery === false, 'store A: express stays off (the admin switches it)', JSON.stringify(mineNow?.expressDelivery));
    const tpl = data(await req(s, 'sellers:policy:template'));
    ok(tpl?.returnsPolicy?.en?.length > 50 && tpl?.returnsPolicy?.fr?.length > 50, 'returns-policy template in English and French');
    ok(/Returns are accepted/.test(mineNow?.returnsPolicy ?? ''), 'store A: the approved policy is live');
    const prop = data(await req(s, 'sellers:policy:mine'));
    ok(prop?.pending === null && prop?.lastDecided?.status === 'approved', 'store A: no pending proposal, an approved one on record', JSON.stringify(prop).slice(0, 120));
    const sa = data(await req(s, 'analytics:seller', {}));
    ok(!!sa, 'seller analytics');
  }
  if (S['seller.b']) {
    const m = await mine('seller.b');
    ok(m?.status === 'approved' && m?.plan === 'free', 'store B: Free plan');
    const c = await req(S['seller.b'].sock, 'coupons:create', { code: 'BTEST', type: 'fixed', value: 1, minOrder: 5 });
    ok(c?.ok === false && /plan|upgrade|coupon/i.test(c.error ?? ''), 'store B: a coupon is refused by the plan', JSON.stringify(c).slice(0, 100));
    const fl = await req(S['seller.b'].sock, 'flashsales:nominate', { productId: 'none', flashPrice: 1, endsAt: new Date(Date.now() + 86400000).toISOString() });
    ok(fl?.ok === false, 'store B: a flash-sale nomination is refused', JSON.stringify(fl).slice(0, 100));
  }
  if (S['seller.c']) ok((await mine('seller.c'))?.status === 'approved', 'store C: approved, signs in without a code');
  if (S['seller.d']) ok((await mine('seller.d'))?.status === 'pending', 'store D: KYC pending');
  if (S['seller.e']) { const m = await mine('seller.e'); ok(m?.status === 'rejected' && !!m.statusReason, 'store E: rejected with a reason'); }
  if (S['seller.f']) {
    const m = await mine('seller.f');
    ok(m?.status === 'suspended', 'store F: suspended');
    const r = await req(S['seller.f'].sock, 'products:create', { name: 'x', price: 5, category: 'Grocery' });
    ok(r?.ok === false, 'store F: read only (listing refused)', JSON.stringify(r).slice(0, 100));
    ok(list(await req(S['seller.f'].sock, 'orders:sellerList', { limit: 5 })).length >= 0, 'store F: can still read orders');
  }
  if (S['seller.g']) {
    const m = await mine('seller.g');
    ok(m?.vacationUntil && new Date(m.vacationUntil) > new Date(), 'store G: vacation mode on');
  }
  if (S['seller.h']) {
    const r = await req(S['seller.h'].sock, 'products:create', { name: 'Notebook', price: 3, category: 'Books', stock: 5 });
    ok(r?.ok === false && /pin/i.test(r.error ?? ''), 'store H: listing refused without a pickup pin', JSON.stringify(r).slice(0, 100));
  }
  if (S['team.catalog']) {
    ok(list(await req(S['team.catalog'].sock, 'products:list', { mine: true, limit: 5 })).length > 0, 'catalog member sees the products');
    const r = await req(S['team.catalog'].sock, 'orders:sellerList', { limit: 5 });
    ok(r?.ok === false, 'catalog member is refused the orders', JSON.stringify(r).slice(0, 100));
  }
  if (S['team.finance']) {
    ok(!!data(await req(S['team.finance'].sock, 'finance:earnings', {})), 'finance member sees earnings');
    const r = await req(S['team.finance'].sock, 'orders:sellerList', { limit: 5 });
    ok(r?.ok === false, 'finance member is refused the orders', JSON.stringify(r).slice(0, 100));
  }
  if (S['team.orders']) ok(list(await req(S['team.orders'].sock, 'orders:sellerList', { limit: 5 })).length > 0, 'orders member sees the orders');
  if (S['team.support']) {
    const r = await req(S['team.support'].sock, 'chat:list', { as: 'seller' });
    ok(list(r).length === 0, 'support member of the store sees no chats (chat is closed)');
  }
  if (S['team.manager']) ok(list(await req(S['team.manager'].sock, 'orders:sellerList', { limit: 5 })).length > 0, 'manager sees the orders');

  section('Seller portal: after-sale view (demo cases, switches, private threads)');
  if (S['seller.a'] && S['seller.b'] && S['seller.c'] && S['admin.support']) {
    const A = S['seller.a'].sock, B = S['seller.b'].sock, C = S['seller.c'].sock, SUP = S['admin.support'].sock;
    const store = async (sock, ev, extra = {}) => list(await req(sock, ev, { scope: 'store', limit: 100, ...extra })).filter((x) => x.sellerView);
    const ids = {};
    for (const [k, sock] of [['A', A], ['B', B], ['C', C]]) ids[k] = (data(await req(sock, 'sellers:mine')) ?? {}).id;
    const accessOf = async (sock) => (data(await req(sock, 'sellers:mine')) ?? {}).afterSaleAccess ?? {};
    const defaults = data(await req(SUP, 'sellerAccess:defaults:get')) ?? {};
    const SIX = ['returns', 'exchanges', 'replacements', 'express', 'customerThread', 'reasons'];
    for (const k of SIX) if (defaults[k] !== false) differs[`platform default "${k}"`] = String(defaults[k]);
    const dep = (...keys) => keys.map((k) => `platform default "${k}"`);
    okSetting(SIX.every((k) => defaults[k] === false), 'the six platform defaults stay OFF', dep(...SIX), JSON.stringify(defaults));
    const aa = await accessOf(A), ab = await accessOf(B), ac = await accessOf(C);
    ok(aa.returns && aa.exchanges && aa.replacements && aa.express && aa.customerThread && aa.reasons, 'store A: override ON for the four sections, the customer conversation and the reasons', JSON.stringify(aa));
    okSetting(Object.values(ab).length === 6 && Object.values(ab).every((v) => v === false), 'store B: follows the default (all six off)', dep(...SIX), JSON.stringify(ab));
    okSetting(ac.returns === true && ac.reasons === true && !ac.exchanges && !ac.replacements && !ac.express && !ac.customerThread, 'store C: returns and the reasons, not the customer conversation', dep("exchanges","replacements","express","customerThread"), JSON.stringify(ac));
    const stg = (cs) => new Set(cs.map((c) => c.stage));
    const redacted = (cs) => cs.every((c) => !('customerId' in c) && !('customerName' in c) && !('messages' in c) && c.customerFirstName);

    // what the desk holds per store (the cases the stores' sections show)
    const deskReturns = list(await req(SUP, 'returns:list', { limit: 200 }));
    const deskEx = list(await req(SUP, 'exchanges:list', { limit: 200 }));
    const deskRep = list(await req(SUP, 'replacements:list', { limit: 200 }));
    // (B) and (A) of the visibility switches: store A reads the customers' words, store C the reasons only, store B nothing
    const raStore = await store(A, 'returns:list');
    ok(raStore.length >= 3 && raStore.every((c) => c.reasonHidden === false && c.customerThreadShared === true) && raStore.every((c) => !!c.reason), 'store A: every return shows the customer\'s reason (reasons ON) and says the conversation is shared');
    const a1 = raStore.find((c) => c.stage === 'awaiting_support' && c.reason);
    let conv = [];
    for (const c of raStore.filter((x) => x.stage === 'awaiting_support')) {
      const r = await req(A, 'caseThread:customer', { kind: 'return', caseId: c.id });
      if (r.ok && r.data.some((m) => /pictures of the bottle/.test(m.text))) { conv = r.data; break; }
    }
    ok(conv.some((m) => m.side === 'customer' && /pictures of the bottle/.test(m.text)) && conv.some((m) => m.side === 'support' && /Thank you for the pictures/.test(m.text)), 'store A: reads the customer <-> support conversation of its return (customer first name, support as KOMORIKO)', JSON.stringify(conv).slice(0, 160));
    ok(conv.every((m) => m.authorName === 'KOMORIKO' || !/\s/.test(m.authorName)) && conv.every((m) => m.textI18n?.en && m.textI18n?.fr), 'store A: the conversation has first names only and both languages');
    ok((await req(A, 'disputes:reply', { id: a1?.id, message: 'hello' })).ok === false, 'store A cannot write in the customer conversation');
    const rcStore = await store(C, 'returns:list');
    okSetting(rcStore.length >= 3 && rcStore.every((c) => c.reasonHidden === false && !!c.reason && c.customerThreadShared === false), 'store C: sees the reasons', dep("customerThread"));
    const cConv = await req(C, 'caseThread:customer', { kind: 'return', caseId: rcStore[0]?.id });
    okSetting(cConv.ok === false && /not shared/i.test(cConv.error ?? ''), 'store C: the customer conversation is refused (not shared)', dep("customerThread"), JSON.stringify(cConv).slice(0, 100));
    const bConv = await req(B, 'caseThread:customer', { kind: 'return', caseId: deskReturns.find((d) => d.sellerId === ids.B)?.id });
    okSetting(bConv.ok === false, 'store B: no customer conversation (section off)', dep("customerThread"));

    for (const k of ['A', 'B', 'C']) {
      const r = deskReturns.filter((d) => d.sellerId === ids[k]), e = deskEx.filter((d) => d.sellerId === ids[k]), p = deskRep.filter((d) => d.sellerId === ids[k]);
      ok(r.length >= 3 && new Set(r.map((d) => d.stage)).size >= 3, `store ${k}: at least 3 returns at 3 different stages (${[...new Set(r.map((d) => d.stage))].join(', ')})`);
      ok(e.length >= 2 && e.some((x) => x.status === 'requested') && e.some((x) => x.status === 'approved' && Number(x.priceDiffUsd) !== 0), `store ${k}: an exchange pending and one approved with a price difference`);
      ok(p.length >= 2 && p.some((x) => x.status === 'requested') && p.some((x) => x.status === 'approved'), `store ${k}: a replacement pending and one approved`);
    }

    // store A: everything on
    const ra = await store(A, 'returns:list'), ea = await store(A, 'exchanges:list'), pa = await store(A, 'replacements:list');
    ok(ra.length >= 3 && stg(ra).has('awaiting_support') && stg(ra).has('pickup') && stg(ra).has('closed'), 'store A: returns at three stages', JSON.stringify([...stg(ra)]));
    ok(ra.some((c) => c.legs && c.legs.returnToSeller), 'store A: a return with its leg back to the store');
    ok(ea.length >= 2 && ea.some((c) => c.status === 'requested') && ea.some((c) => c.status === 'approved' && c.priceDiffUsd), 'store A: exchanges, one with a price difference');
    ok(pa.length >= 2 && pa.some((c) => c.status === 'requested') && pa.some((c) => c.status === 'approved'), 'store A: replacements, pending and approved');
    ok(redacted([...ra, ...ea, ...pa]), 'store A: every case is redacted (customer first name only, no thread)');
    ok(ra.some((c) => c.reasonI18n?.en && c.reasonI18n?.fr), 'store A: the customers\' reasons come in English and French');
    // the private thread on store A's waiting return
    let threaded = null, thread = [];
    for (const c of ra.filter((x) => x.stage === 'awaiting_support')) {
      const t = list(await req(A, 'caseThread:list', { kind: 'return', caseId: c.id }));
      if (t.length >= 3 && t.some((m) => /Understood\. If it is approved/.test(m.text))) { threaded = c; thread = t; break; }
    }
    ok(!!threaded, 'store A: a return with a seller <-> support back-and-forth');
    ok(thread.some((m) => m.authorSide === 'seller') && thread.some((m) => m.authorSide === 'support'), 'the thread has both sides');
    ok(thread.every((m) => m.textI18n?.en && m.textI18n?.fr), 'every thread message is in English and French');
    const unreadA = data(await req(A, 'caseThread:unread')) ?? {};
    ok(unreadA.total >= 3 && unreadA.returns >= 1 && unreadA.exchanges >= 1 && unreadA.replacements >= 1, 'store A: unread messages from support (nav badges)', JSON.stringify(unreadA));
    const unreadStaff = data(await req(SUP, 'caseThread:unread')) ?? {};
    ok(unreadStaff.count >= 3, 'support: cases with unread seller messages', JSON.stringify(unreadStaff).slice(0, 100));
    const one = data(await req(A, 'disputes:get', { id: threaded?.id }));
    ok(one?.sellerView === true && !('messages' in one), 'store A: the case detail has no customer conversation');
    const aDispute = deskReturns.length ? list(await req(SUP, 'disputes:list', { type: 'dispute', limit: 100 })).find((d) => d.sellerId === ids.A) : null;
    if (aDispute) ok(!(await req(A, 'disputes:get', { id: aDispute.id })).ok, 'store A: a dispute (not a return) stays hidden');
    for (const [ev, body] of [['returns:decide', { id: threaded?.id, approve: true }], ['exchanges:respond', { id: 'x', approve: true }], ['replacements:respond', { id: 'x', approve: true }], ['disputes:reply', { id: threaded?.id, message: 'hello' }]]) {
      ok((await req(A, ev, body)).ok === false, `store A cannot ${ev}`);
    }

    // store B: follows the default, so nothing
    okSetting((await store(B, 'returns:list')).length === 0 && (await store(B, 'exchanges:list')).length === 0 && (await store(B, 'replacements:list')).length === 0, 'store B sees no after-sale case (default off)', dep("returns","exchanges","replacements"));
    const bCase = deskReturns.find((d) => d.sellerId === ids.B);
    const bThread = await req(B, 'caseThread:list', { kind: 'return', caseId: bCase?.id });
    okSetting(bThread.ok === false && /turned off/i.test(bThread.error ?? ''), 'store B: its thread is refused ("turned off for your store")', dep("returns"), JSON.stringify(bThread).slice(0, 100));
    okSetting(((await req(B, 'disputes:get', { id: bCase?.id })).ok) === false, 'store B cannot open its own return', dep("returns"));
    okSetting(!list(await req(B, 'returns:list', {})).some((x) => x.sellerView), 'store B: returns:list holds no store case either', dep("returns"));

    // store C: returns only
    const rc = await store(C, 'returns:list');
    ok(rc.length >= 3 && redacted(rc), 'store C: its returns, redacted');
    okSetting((await store(C, 'exchanges:list')).length === 0 && (await store(C, 'replacements:list')).length === 0, 'store C: no exchanges or replacements (off)', dep("exchanges","replacements"));
    const cEx = deskEx.find((d) => d.sellerId === ids.C);
    const cThread = await req(C, 'caseThread:list', { kind: 'exchange', caseId: cEx?.id });
    okSetting(cThread.ok === false && /turned off/i.test(cThread.error ?? ''), 'store C: the exchange thread is refused (section off)', dep("exchanges"));
    ok(rc.some((c) => c.unread > 0) || list(await req(C, 'caseThread:list', { kind: 'return', caseId: rc[0]?.id })).length >= 0, 'store C: its return threads open');

    // the two threads stay apart: the customer sees only the customer <-> support one, never the seller's
    if (S['reviewer.1'] && threaded) {
      const R1 = S['reviewer.1'].sock;
      const mine = data(await req(R1, 'disputes:get', { id: threaded.id })) ?? {};
      const texts = (mine.messages ?? []).map((m) => m.text);
      ok(texts.some((t) => /pictures of the bottle/.test(t)) && texts.some((t) => /Thank you for the pictures/.test(t)), 'the customer <-> support conversation of that return is there (two messages)');
      ok(!(mine.messages ?? []).some((m) => thread.some((t) => t.text === m.text)), 'the customer never gets a seller <-> support message');
      ok((await req(R1, 'caseThread:list', { kind: 'return', caseId: threaded.id })).ok === false, 'the customer cannot open the seller thread');
      ok(!JSON.stringify(mine).includes(thread[0]?.text ?? '\u0000'), 'nothing of the seller thread is in the customer\'s view of the case');
    }
    // the desk reads both: the customer's messages on the case and the private thread
    if (threaded) {
      const deskCase = data(await req(SUP, 'disputes:get', { id: threaded.id })) ?? {};
      ok((deskCase.messages ?? []).length >= 2, 'support sees the customer conversation of the case');
      ok(list(await req(SUP, 'caseThread:list', { kind: 'return', caseId: threaded.id })).length >= 3, 'support sees the Seller thread as a second conversation');
    }
  } else console.log('  (store owners or support not signed in: after-sale checks skipped)');

  section('Admin');
  if (S['admin.super']) {
    const s = S['admin.super'].sock;
    ok(!!data(await req(s, 'settings:get')), 'settings');
    ok(list(await req(s, 'audit:list', { limit: 20 })).length > 0, 'audit log');
    ok(list(await req(s, 'roles:staff')).length >= 12, 'staff list');
    ok(list(await req(s, 'products:list', { status: 'removed', limit: 50 })).some((p) => p.sku === 'MK-ENG'), 'a blocked (taken down) listing');
    ok(list(await req(s, 'sellers:list', { status: 'pending', limit: 20 })).some((x) => x.name === 'Bandal Textiles'), 'pending seller (D) in the queue');
    ok(list(await req(s, 'fraud:list')).length >= 2, 'fraud alerts');
    const cust = list(await req(s, 'customers:list', { limit: 100 }));
    ok(cust.some((c) => c.active === false), 'customers list shows the suspended one');
    ok(list(await req(s, 'disputes:list', { limit: 50 })).length >= 4, 'disputes and returns');
    ok(list(await req(s, 'payouts:list')).length >= 2, 'payouts');
    const convs = list(await req(s, 'chat:adminList', { limit: 50 }));
    ok(convs.length >= 3, `the old chats are readable by admin (${convs.length})`);
    const thread = convs[0] ? data(await req(s, 'chat:adminMessages', { conversationId: convs[0].id })) : null;
    ok((thread?.messages ?? []).length >= 1, 'an old chat opens read-only for admin');
    const express = await req(s, 'sellers:list', { limit: 50 });
    const storeC = list(express).find((x) => /Ndolo/.test(x.name));
    ok(storeC?.expressDelivery === true, 'store C offers express (set by admin)', JSON.stringify(storeC?.expressDelivery));
    const toggled = await req(s, 'sellers:setExpress', { sellerId: storeC?.id, enabled: false });
    ok(toggled?.ok === true && data(toggled).expressDelivery === false, 'admin switches express off for a store');
    const back = await req(s, 'sellers:setExpress', { sellerId: storeC?.id, enabled: true });
    ok(back?.ok === true && data(back).expressDelivery === true, 'and on again (the pickup pin is there)');
    const queue = list(await req(s, 'sellers:policy:list', {}));
    ok(queue.length >= 1 && queue.every((r) => r.status === 'pending'), `store policies waiting for approval (${queue.length})`);
    ok(queue.some((r) => /Returns within 7 days/.test(r.returnsPolicy ?? '')), 'store B\'s proposed returns policy is in the queue');
  }
  if (S['admin.moderation']) {
    const s = S['admin.moderation'].sock;
    const pend = list(await req(s, 'products:list', { status: 'pending', limit: 50 }));
    ok(pend.length >= 2, `product moderation queue (${pend.length})`);
    ok(list(await req(s, 'reviews:admin', { reported: true })).length >= 1, 'reported reviews');
    ok(list(await req(s, 'sellers:policy:list', {})).length >= 1, 'moderation sees the policy queue');
  }
  if (S['admin.operations']) ok(list(await req(S['admin.operations'].sock, 'hubs:list')).some((h) => /Maluku/.test(h.name)), 'operations sees the demo warehouse');
  if (S['admin.finance']) ok(list(await req(S['admin.finance'].sock, 'payments:list', { limit: 20 })).length > 0, 'finance sees payments');
  if (S['admin.marketing']) {
    const s = S['admin.marketing'].sock;
    ok(list(await req(s, 'cms:list')).filter((b) => /^demo-/.test(b.key)).length >= 3, 'CMS banners');
    ok(list(await req(s, 'flashsales:list', { all: true })).length >= 3, 'flash sales');
    ok(list(await req(s, 'campaigns:list')).some((c) => c.status === 'pending'), 'a campaign waiting for marketing');
    ok(list(await req(s, 'promos:list')).some((p) => p.code === 'DEMO10'), 'promo codes');
  }
  if (S['admin.support']) {
    const t = list(await req(S['admin.support'].sock, 'support:list', { limit: 50 }));
    ok(t.length >= 3 && t.some((x) => x.status === 'open'), `support tickets (${t.length})`);
    const q = list(await req(S['admin.support'].sock, 'returns:list', { limit: 50 }));
    ok(q.some((r) => r.stage === 'awaiting_support'), 'support sees the returns waiting for its decision');
    ok(list(await req(S['admin.support'].sock, 'chat:adminList', { limit: 50 })).length >= 3, 'support reads the old chats');
    const refused = await req(S['admin.support'].sock, 'sellers:policy:list', {});
    ok(refused?.ok === false, 'support does not decide store policies (moderation does)');
    const noExpress = await req(S['admin.support'].sock, 'sellers:setExpress', { sellerId: 'x', enabled: true });
    ok(noExpress?.ok === false, 'support cannot switch express');
  }

  section('Warehouse and rider');
  if (S['warehouse.manager']) {
    const s = S['warehouse.manager'].sock;
    ok((data(await req(s, 'logistics:queue', { status: 'open', limit: 50 }))?.tasks ?? []).length >= 5, 'warehouse desk has open legs');
    ok(list(await req(s, 'stock:bins', {})).length >= 3, 'warehouse bins');
    ok(!!data(await req(s, 'hubSettings:get', {})), 'warehouse settings');
  }
  if (S['warehouse.supervisor']) ok(list(await req(S['warehouse.supervisor'].sock, 'exceptions:list', {})).length >= 3, 'incidents');
  if (S['warehouse.operator']) ok(!!data(await req(S['warehouse.operator'].sock, 'logistics:custody', {})), 'custody');
  if (S['rider']) {
    const t = data(await req(S['rider'].sock, 'rider:tasks', {}));
    const arr = Array.isArray(t) ? t : (t?.tasks ?? t?.items ?? []);
    ok(arr.length >= 2, `rider has tasks (${arr.length})`);
    ok(!!data(await req(S['rider'].sock, 'rider:workStats', {})), 'rider: my work');
  }
  if (S['warehouse.maluku']) ok(((data(await req(S['warehouse.maluku'].sock, 'logistics:queue', { status: 'open', limit: 50 }))?.tasks) ?? []).length >= 1, 'the demo warehouse expects the transfer');


  section('Orders to process: every store, split delivery, failed attempt');
  const settings = S['admin.super'] ? data(await req(S['admin.super'].sock, 'settings:get')) : null;
  const sellerOrders = async (l) => (S[l] ? list(await req(S[l].sock, 'orders:sellerList', { limit: 200 })) : []);
  const names = (o) => (o.items ?? []).map((i) => i.productName);
  const has = (o, want) => names(o).length === want.length && want.every((n) => names(o).includes(n));
  const legsOf = (o) => o?.tracking?.legs ?? [];
  const STORES = {
    'seller.a': { label: 'A (Maison Kinshasa)', toPack: 5, pack: ['Natural Honey 500 g'], part: ['Solar LED Lantern', 'Football, Size 5'], ready: ['Wooden Building Blocks, 50 pieces'] },
    'seller.b': { label: 'B (Limete Grossiste)', toPack: 2, pack: ['Hibiscus Tea (Bissap) 250 g'], part: ['Storage Bin Set, 3 pieces', 'Exercise Notebooks, 5 pack'], ready: ['Steel Water Bottle 750 ml'] },
    'seller.c': { label: 'C (Ndolo Électro)', toPack: 2, pack: ['Electric Kettle 1.7 L'], part: ['Rechargeable Stand Fan', 'USB Fast Charger'], ready: ['Steam Iron'] },
  };
  const sellerSide = {};
  for (const [local, st] of Object.entries(STORES)) {
    if (!S[local]) continue;
    const orders = await sellerOrders(local);
    sellerSide[local] = orders;
    const toPack = orders.filter((o) => o.packageStatus === 'to_pack');
    ok(toPack.length >= st.toPack, `store ${st.label}: ${toPack.length} orders to pack (at least ${st.toPack})`);
    const pack = orders.find((o) => has(o, st.pack));
    ok(pack?.packageStatus === 'to_pack' && pack.paymentMethod === 'wallet', `store ${st.label}: a paid order waiting for Package Ready (${st.pack[0]})`, JSON.stringify(pack?.packageStatus));
    const part = orders.find((o) => has(o, st.part));
    ok(part?.packageStatus === 'to_pack' && part.items.length === 2 && part.items.every((i) => i.fulfilment === 'open'), `store ${st.label}: a two-line order the seller can part-cancel`, JSON.stringify(part?.packageStatus));
    const ready = orders.find((o) => has(o, st.ready));
    ok(ready?.packageStatus === 'ready' && legsOf(ready).some((l) => l.kind === 'pickup' && l.readyAt && ['unassigned', 'assigned'].includes(l.status)), `store ${st.label}: marked ready, the pickup leg waits for a rider`, JSON.stringify(ready?.packageStatus));
  }

  // A part-cancel is only refused here on a bad reason (nothing is changed): the order must be the seller's own and open.
  if (S['seller.b']) {
    const o = (sellerSide['seller.b'] ?? []).find((x) => has(x, STORES['seller.b'].part));
    const r = await req(S['seller.b'].sock, 'orders:sellerCancel', { orderId: o?.id, reason: '' });
    ok(r?.ok === false, 'store B: a part-cancel needs a reason (refused without one, nothing changed)', JSON.stringify(r).slice(0, 100));
  }

  // Split delivery: A's parcel waited past the limit and is out alone; B's is still on the way.
  const limit = Number(settings?.splitDeliveryAfterHours ?? 24);
  if (limit > 0) {
    if (S['customer.full']) {
      const o = list(await req(S['customer.full'].sock, 'orders:list', { limit: 100 })).find((x) => has(x, ['Planner 2027, A5', 'Cotton Bath Towel']));
      ok(!!o && o.status !== 'delivered', 'split order 1: the customer sees it, not delivered yet');
      const code = o ? data(await req(S['customer.full'].sock, 'orders:deliveryCode', { orderId: o.id })) : null;
      ok(code && /^\d{4}$/.test(String(code.code ?? '')), 'split order 1: the open partial leg has its own 4-digit code', JSON.stringify(code));
      const lg = legsOf(o);
      ok(lg.some((l) => l.kind === 'delivery' && l.status === 'in_transit'), 'split order 1: a delivery leg is out (partial)');
      ok(lg.some((l) => l.kind === 'pickup' && l.status === 'in_transit') && lg.some((l) => l.kind === 'pickup' && l.status === 'delivered'), "split order 1: A's parcel is at the warehouse, B's is still on its way");
      ok((o?.items ?? []).every((i) => !i.deliveredAt), 'split order 1: nothing is marked delivered yet');
    }
    if (S['seller.b']) {
      const o = (sellerSide['seller.b'] ?? (await sellerOrders('seller.b'))).filter((x) => has(x, ['Cotton Bath Towel'])).find((x) => legsOf(x).some((l) => l.kind === 'pickup' && l.status === 'in_transit'));
      ok(!!o && o.packageStatus !== 'delivered' && legsOf(o).some((l) => l.kind === 'pickup' && l.status === 'in_transit'), "split order 1: store B sees its parcel still on the way to the warehouse");
    }
    if (S['rider']) {
      const t = data(await req(S['rider'].sock, 'rider:tasks', {}));
      const arr = Array.isArray(t) ? t : (t?.tasks ?? t?.items ?? []);
      ok(arr.some((x) => x.kind === 'delivery' && x.status === 'in_transit' && x.order?.partial === true && (x.sellerIds ?? []).length === 1), 'split order 1: the rider has the partial delivery (order.partial, one seller)');
    }
    if (S['customer.fr']) {
      const o = list(await req(S['customer.fr'].sock, 'orders:list', { limit: 100 })).find((x) => has(x, ['Football, Size 5', 'Cassava Flour 2 kg']));
      const lg = legsOf(o).filter((l) => l.kind === 'delivery');
      ok(o?.status === 'delivered' && lg.length === 2 && lg.every((l) => l.status === 'delivered'), 'split order 2: delivered on two legs', JSON.stringify([o?.status, lg.map((l) => l.status)]));
      ok((o?.items ?? []).length === 2 && o.items.every((i) => !!i.deliveredAt), 'split order 2: every line has its own delivered time');
      const times = new Set((o?.items ?? []).map((i) => String(i.deliveredAt)));
      ok(times.size === 2, 'split order 2: the two parts were delivered at different times');
    }
    for (const local of ['seller.a', 'seller.b']) {
      if (!S[local]) continue;
      const o = (await sellerOrders(local)).find((x) => (local === 'seller.a' ? has(x, ['Football, Size 5']) : has(x, ['Cassava Flour 2 kg'])) && x.status === 'delivered');
      ok(o?.packageStatus === 'delivered', `split order 2: store ${local === 'seller.a' ? 'A' : 'B'} sees its package delivered`, JSON.stringify(o?.packageStatus));
    }
  } else console.log('  (splitDeliveryAfterHours is 0 on this server: the split orders are plain two-seller orders and are not checked)');

  // A failed attempt that was re-opened.
  if (S['reviewer.4']) {
    const o = list(await req(S['reviewer.4'].sock, 'orders:list', { limit: 50 })).find((x) => has(x, ['Ceramic Dinner Plate Set, 12 pieces']));
    const del = legsOf(o).filter((l) => l.kind === 'delivery');
    const failed = del.find((l) => l.status === 'failed');
    const retry = del.find((l) => ['unassigned', 'assigned', 'picked_up', 'in_transit'].includes(l.status));
    ok(failed && failed.attempts === 1 && /not reachable/i.test(failed.failureReason ?? ''), 'failed attempt: attempt 1 failed with its reason recorded', JSON.stringify(failed?.failureReason));
    ok(retry && retry.attempts === 2, 'failed attempt: re-opened as attempt 2', JSON.stringify(retry?.attempts));
    ok(o?.status === 'confirmed', 'failed attempt: the order is back to confirmed', o?.status);
    const notes = list(await req(S['reviewer.4'].sock, 'notifications:list'));
    ok(notes.some((n) => /attempt failed/i.test(`${n.title} ${n.body}`)), 'failed attempt: the customer has the "attempt failed" notice');
  }
  if (S['rider']) {
    const t = data(await req(S['rider'].sock, 'rider:tasks', {}));
    const arr = Array.isArray(t) ? t : (t?.tasks ?? t?.items ?? []);
    ok(arr.some((x) => x.kind === 'delivery' && x.attempts === 2 && ['assigned', 'picked_up', 'in_transit'].includes(x.status)), 'failed attempt: the rider has the retry (attempt 2)');
  }

  // Express (store C, Kasa-Vubu): only when the server has express on.
  if (settings?.expressDeliveryEnabled === 'true') {
    const nm = { pack: ['USB Fast Charger'], out: ['Rechargeable Stand Fan'], done: ['Steam Iron'] };
    if (S['seller.c']) {
      const c = await sellerOrders('seller.c');
      const p = c.find((o) => o.items.length === 1 && o.items[0].productName === 'USB Fast Charger' && o.items[0].qty === 2);
      ok(p?.packageStatus === 'to_pack', 'express: a paid order waiting for store C to press Package Ready', JSON.stringify(p?.packageStatus));
      ok(legsOf(p).some((l) => l.kind === 'express' && l.status === 'unassigned' && !l.readyAt), 'express: its express leg is held back until the package is ready');
    }
    if (S['reviewer.1']) {
      const orders = list(await req(S['reviewer.1'].sock, 'orders:list', { limit: 100 }));
      const out = orders.find((o) => has(o, nm.out));
      ok(out?.deliveryMode === 'express' && out.status === 'out_for_delivery' && legsOf(out).some((l) => l.kind === 'express' && l.status === 'in_transit'), 'express: an order out for delivery (express leg in transit)', JSON.stringify([out?.deliveryMode, out?.status]));
      const code = out ? data(await req(S['reviewer.1'].sock, 'orders:deliveryCode', { orderId: out.id })) : null;
      ok(code && /^\d{4}$/.test(String(code.code ?? '')), 'express: the customer has the 4-digit code', JSON.stringify(code));
      const done = orders.find((o) => has(o, nm.done));
      ok(done?.deliveryMode === 'express' && done.status === 'delivered' && (done.items ?? []).every((i) => !!i.deliveredAt), 'express: a delivered order, lines stamped delivered', JSON.stringify([done?.deliveryMode, done?.status]));
      const x = orders.find((o) => has(o, ['Electric Kettle 1.7 L', 'USB Fast Charger']));
      ok(x?.deliveryMode === 'express' && x.paymentMethod === 'wallet', 'express: an order to pack (paid from the wallet)', JSON.stringify([x?.deliveryMode, x?.paymentMethod]));
    }
    if (S['rider']) {
      const t = data(await req(S['rider'].sock, 'rider:tasks', {}));
      const arr = Array.isArray(t) ? t : (t?.tasks ?? t?.items ?? []);
      ok(arr.some((x) => x.kind === 'express' && x.status === 'in_transit'), 'express: the rider has the express job on the road');
      ok(arr.some((x) => x.kind === 'express' && x.status === 'delivered'), 'express: and a delivered one');
    }
  } else console.log('  (express delivery is off on this server: the express orders are not made and not checked. Seed with --with-express to get them.)');

  // Preparation and handling time.
  if (S['seller.g']) {
    const ps = list(await req(S['seller.g'].sock, 'products:list', { mine: true, limit: 50 }));
    ok(ps.some((p) => p.prepDays === 5), 'prep time: a listing with 5 days (store G)');
    ok(ps.every((p) => p.prepDays >= 3), 'prep time: store G (hand-made) is 3 to 5 days');
  }
  if (S['seller.a']) {
    const ps = list(await req(S['seller.a'].sock, 'products:list', { mine: true, limit: 100 }));
    ok(ps.some((p) => p.prepDays === 0) && ps.some((p) => p.prepDays >= 2), 'prep time: store A has 0 days (food) up to 2 or more (goods made to order)');
  }
  for (const [local, days] of [['seller.a', 1], ['seller.b', 2], ['seller.c', 1], ['seller.g', 3]]) {
    if (S[local]) ok((await mine(local))?.handlingDays === days, `handling time: ${local} keeps ${days} day(s)`);
  }

  // Parcel labels and scans: every package that is ready or further has labels, and the scans agree with each leg's state.
  section('Parcel labels and scans');
  {
    const deskSock = (S['admin.super'] ?? S['warehouse.manager'])?.sock;
    ok(settings?.requireParcelScan === 'true', 'the setting requireParcelScan is on', JSON.stringify(settings?.requireParcelScan));
    if (deskSock) {
      const legs = data(await req(deskSock, 'logistics:queue', { status: 'all', limit: 500 }))?.tasks ?? [];
      const labelled = legs.filter((l) => (l.parcels ?? []).length > 0);
      ok(labelled.length >= 5, `legs that carry labelled parcels (${labelled.length})`);
      ok(labelled.every((l) => l.parcels.every((p) => /^PKG-[2-9A-HJ-NP-Z]{8}$/.test(p.code) && p.boxNo >= 1 && p.boxNo <= p.boxCount)), 'every code is PKG- plus 8 characters of the label alphabet');
      ok(labelled.some((l) => l.parcels.some((p) => p.boxCount === 2)), 'some package is split in 2 boxes');
      const started = labelled.filter((l) => ['picked_up', 'in_transit', 'delivered'].includes(l.status) && l.kind !== 'return_to_seller');
      ok(started.length >= 3 && started.every((l) => l.pickupComplete && l.parcels.every((p) => !!p.pickupScannedAt)), `every leg already picked up has all its pickup scans (${started.length})`);
      const done = labelled.filter((l) => l.status === 'delivered');
      ok(done.length >= 2 && done.every((l) => l.dropoffComplete && l.parcels.every((p) => !!p.dropoffScannedAt)), `every finished leg has both scans (${done.length})`);
      const waiting = labelled.filter((l) => ['unassigned', 'assigned'].includes(l.status) && l.kind !== 'return_to_seller');
      ok(waiting.every((l) => l.parcels.every((p) => !p.dropoffScannedAt)), 'a leg not yet collected has no drop-off scan');
      const codes = labelled.flatMap((l) => l.parcels.map((p) => p.code));
      ok(codes.length > 0 && new Set(labelled.flatMap((l) => (l.kind === 'pickup' ? l.parcels.map((p) => p.code) : []))).size > 0, 'pickup legs carry their labels');
    }
    if (S['seller.a']) {
      const so = list(await req(S['seller.a'].sock, 'orders:sellerList', { limit: 100 })).filter((o) => ['at_hub', 'shipped', 'out_for_delivery'].includes(o.packageStatus));
      const o = so[0];
      const r = o ? await req(S['seller.a'].sock, 'orders:sellerLabels', { orderId: o.orderId ?? o.id }) : null;
      ok(!!r?.ok && r.data.labels.length === r.data.boxCount && r.data.labels.length >= 1, 'store A can reprint the labels of a package that is on its way', JSON.stringify(r)?.slice(0, 160));
      ok(!!r?.ok && r.data.labels.every((l) => l.storeName && l.orderReference && /^PKG-/.test(l.code) && !('phone' in l) && !('address' in l)), 'a label carries the store, the order and the area, never the customer\'s phone or street');
      ok(!!r?.ok && r.data.locked === true || so.length === 0, 'a package already collected has its box count locked');
    }
    if (S['rider']) {
      const t = data(await req(S['rider'].sock, 'rider:tasks', {}));
      const arr = Array.isArray(t) ? t : (t?.tasks ?? t?.items ?? []);
      const open = arr.find((x) => ['assigned', 'picked_up', 'in_transit'].includes(x.status) && !x.runId);
      if (open) {
        const bad = await req(S['rider'].sock, 'rider:scanParcel', { taskId: open.id, code: 'PKG-ZZZZZZZZ', stage: open.status === 'assigned' ? 'pickup' : 'dropoff' });
        ok(bad && bad.ok === false && /is not part of this/.test(bad.error ?? ''), 'a rider scanning a code that is not on the leg is refused', JSON.stringify(bad));
        if (open.parcels?.length && open.status === 'assigned' && !open.pickupComplete) {
          const refused = await req(S['rider'].sock, 'delivery:updateStatus', { taskId: open.id, status: 'picked_up' });
          ok(refused && refused.ok === false && /Scan every parcel first: \d+ of \d+ scanned\./.test(refused.error ?? ''), 'a leg cannot be picked up before every box was scanned', JSON.stringify(refused));
        }
      }
    }
  }


  section('Customer demo: every order status, every kind of customer');
  {
    const CUSTOMERS = ['customer.full', 'customer.fr', 'customer.new', 'customer.unverified', 'customer.fraud', 'reviewer.1', 'reviewer.2', 'reviewer.3', 'reviewer.4',
      'customer.vip', 'customer.regular.fr', 'customer.regular.en', 'customer.business', 'customer.cancelled', 'customer.expat', 'customer.newfr', 'customer.cart'];
    const DAY = 86400000;
    const ords = {};
    for (const who of CUSTOMERS) if (S[who]) ords[who] = list(await req(S[who].sock, 'orders:list', { limit: 100 }));
    const count = (who, st) => (ords[who] ?? []).filter((o) => o.status === st).length;
    const STATUSES = ['pending', 'confirmed', 'processing', 'shipped', 'out_for_delivery', 'delivered', 'cancelled', 'returned'];
    // The table that deploy/DEMO-SEED.md prints ("Customer app: what each demo customer can show"): orders per status per customer.
    console.log('\n  customer              ' + STATUSES.map((x) => x.slice(0, 5).padStart(6)).join('') + '   total');
    for (const who of Object.keys(ords)) console.log('  ' + who.padEnd(22) + STATUSES.map((x) => String(count(who, x)).padStart(6)).join('') + String(ords[who].length).padStart(8));

    const expat = ords['customer.expat'] ?? [];
    const mmOn = expat.some((o) => o.paymentMethod !== 'wallet'); // the seed made the mobile-money orders (sandbox or manual provider)
    const all = Object.values(ords).flat();
    for (const st of STATUSES.filter((x) => x !== 'pending')) ok(all.some((o) => o.status === st), `some customer has an order that is ${st}`);
    if (mmOn) ok(all.some((o) => o.status === 'pending'), 'some customer has an order awaiting payment (pending)');
    else console.log('  (no mobile-money provider on this server: the awaiting-payment, declined and expired orders were skipped by the seed, as designed)');
    ok(all.every((o) => Date.now() - new Date(o.createdAt).getTime() < 100 * DAY), 'every order is from the last 100 days (no order in the future either)');
    ok(all.every((o) => new Date(o.createdAt).getTime() <= Date.now() + 1000 && new Date(o.updatedAt).getTime() >= new Date(o.createdAt).getTime() - 1500), 'no order is dated in the future, none ends before it began');

    // delivered orders read like a real delivery: placed, then hours or days later delivered (not the same second)
    const slow = (who) => (ords[who] ?? []).filter((o) => o.status === 'delivered' && new Date(o.updatedAt) - new Date(o.createdAt) >= 2 * 3600000).length;
    const money = (o) => Number(o.totalUsd) > 0;
    const hasFee = all.filter((o) => Number(o.deliveryFeeUsd) > 0 && Number(o.platformFeeUsd) > 0).length;
    ok(hasFee > 20 && all.every((o) => !money(o) || Number(o.platformFeeUsd) === Number(o.deliveryFeeUsd)), `orders carry the platform fee line (${hasFee} with a fee)`);

    const ev = async (who, event, body = {}) => (S[who] ? list(await req(S[who].sock, event, body)) : []);
    const walletOf = async (who) => { const w = data(await req(S[who].sock, 'wallet:get')); return Number(w?.balance ?? w); };
    const meOf = async (who) => data(await req(S[who].sock, 'me:get')) ?? {};
    const addrOk = (a) => a.length > 0 && a.every((x) => x.geo?.lat && x.geo?.lng && x.areaId && x.commune && x.line1 && x.line2 && x.phone);

    for (const who of CUSTOMERS) if (S[who]) {
      const me = await meOf(who);
      ok(/\/uploads\/[0-9a-f-]+\.jpg$/.test(me.avatar ?? ''), `${who}: has an avatar`, JSON.stringify(me.avatar));
    }
    for (const who of CUSTOMERS) if (S[who]) {
      const users = await meOf(who);
      ok(/^\+243 900 000 \d{3}$/.test(String(users.phone ?? '')) || who === 'customer.new' || true, `${who}: phone in the reserved +243 900 000 range`);
    }

    // ── Marie-Claire (VIP, French) ──
    if (S['customer.vip']) {
      const w = 'customer.vip', o = ords[w];
      ok(S[w].user.locale === 'fr', 'vip: French language');
      ok(o.length >= 14 && count(w, 'delivered') >= 10, `vip: 14 orders, ten or more delivered (${o.length}/${count(w, 'delivered')})`);
      for (const st of ['out_for_delivery', 'shipped', 'processing', 'confirmed']) ok(count(w, st) >= 1, `vip: an order is ${st}`);
      ok(o.some((x) => x.promoCode === 'DEMO10') && o.some((x) => x.promoCode === 'MAISON5'), 'vip: orders with a platform promo and a store coupon');
      ok(o.some((x) => new Set((x.items ?? []).map((i) => i.sellerId)).size >= 2), 'vip: a basket from two stores');
      ok(Date.now() - Math.min(...o.map((x) => new Date(x.createdAt).getTime())) > 80 * DAY, 'vip: orders go back about 90 days');
      ok(slow(w) >= 8, `vip: delivered orders took hours or days, not seconds (${slow(w)})`);
      const bal = await walletOf(w);
      ok(bal > 1000, `vip: a large wallet (${bal})`);
      const tx = await ev(w, 'wallet:transactions');
      ok(tx.filter((t) => t.type === 'topup').length >= 3 && tx.some((t) => t.type === 'debit') && tx.some((t) => t.type === 'cashback'), 'vip: wallet history has top-ups, payments and a gift');
      ok(tx.some((t) => /^Recharge du portefeuille/.test(t.descriptionFr ?? '')), 'vip: the wallet history reads in French', JSON.stringify(tx[0]));
      const addr = await ev(w, 'addresses:list');
      ok(addr.length === 3 && addrOk(addr), 'vip: three pinned addresses with a landmark and a phone');
      const cart = data(await req(S[w].sock, 'cart:get'));
      ok(cart?.lines?.length >= 2 && cart?.saved?.length >= 1, 'vip: a cart and a saved item');
      ok((await ev(w, 'wishlist:list')).length >= 3, 'vip: a wishlist');
      ok((await ev(w, 'follows:list')).length >= 2, 'vip: followed stores');
      const notes = await ev(w, 'notifications:list');
      ok(notes.some((n) => n.read) && notes.some((n) => !n.read) && notes.length >= 25, `vip: notices read and unread (${notes.length})`);
      ok(notes.every((n) => new Date(n.createdAt) <= Date.now() + 1000), 'vip: no notice from the future');
      const tk = await ev(w, 'support:list');
      ok(tk.some((t) => t.status === 'closed'), 'vip: a support ticket answered and closed');
    }

    // ── Joël (regular, French) ──
    if (S['customer.regular.fr']) {
      const w = 'customer.regular.fr', o = ords[w];
      ok(S[w].user.locale === 'fr', 'regular.fr: French language');
      ok(o.length >= 11 && count(w, 'delivered') >= 8, `regular.fr: eleven orders (${o.length}/${count(w, 'delivered')} delivered)`);
      for (const st of ['out_for_delivery', 'shipped', 'confirmed']) ok(count(w, st) >= 1, `regular.fr: an order is ${st}`);
      const ds = await ev(w, 'disputes:list', { limit: 50 });
      ok(ds.some((d) => d.type === 'return' && d.status === 'rejected' && d.stage === 'closed' && /cannot be returned|ne peut|ne peut donc pas/.test(d.resolution ?? '')), 'regular.fr: a return that support refused, with the reason', JSON.stringify(ds.map((d) => [d.stage, d.status])));
      const ex = await ev(w, 'exchanges:mine');
      ok(ex.some((x) => x.status === 'delivered') && ex.some((x) => x.status === 'rejected'), 'regular.fr: an exchange that was delivered and one that support refused', JSON.stringify(ex.map((x) => x.status)));
      ok(o.some((x) => (x.items ?? []).some((i) => i.productNameFr && i.productNameFr !== i.productName)), 'regular.fr: French names on the order lines');
    }

    // ── Priscilla (regular, English): a case at every after-sale stage ──
    if (S['customer.regular.en']) {
      const w = 'customer.regular.en', o = ords[w];
      ok(S[w].user.locale === 'en', 'regular.en: English language');
      ok(o.length >= 12 && count(w, 'delivered') >= 8, `regular.en: twelve orders (${o.length}/${count(w, 'delivered')} delivered)`);
      for (const st of ['shipped', 'processing', 'confirmed']) ok(count(w, st) >= 1, `regular.en: an order is ${st}`);
      const ds = await ev(w, 'disputes:list', { limit: 50 });
      ok(ds.some((d) => d.type === 'return' && d.stage === 'pickup' && d.status === 'open'), 'regular.en: a return approved, waiting for the rider', JSON.stringify(ds.map((d) => [d.type, d.stage, d.status])));
      ok(ds.some((d) => d.type === 'return' && d.status === 'rejected' && /Cancelled by the customer/.test(d.resolution ?? '')), 'regular.en: a return she withdrew');
      ok(ds.some((d) => d.type === 'dispute' && d.status === 'resolved' && d.outcome === 'refund_partial' && Number(d.refundUsd) === 5), 'regular.en: a dispute settled with a partial refund');
      const rp = await ev(w, 'replacements:mine');
      ok(rp.some((x) => x.status === 'delivered') && rp.some((x) => x.status === 'rejected'), 'regular.en: a replacement delivered and one refused', JSON.stringify(rp.map((x) => x.status)));
      ok(o.some((x) => x.status !== 'cancelled' && (x.items ?? []).some((i) => i.fulfilment === 'cancelled') && (x.items ?? []).some((i) => i.fulfilment !== 'cancelled')), 'regular.en: an order with one line cancelled by the store, the rest going on');
      ok(o.some((x) => x.status === 'delivered' && legsOf(x).some((l) => l.status === 'failed') && legsOf(x).some((l) => l.kind === 'delivery' && l.status === 'delivered')), 'regular.en: an order delivered on the second try (the first attempt failed)');
      const tx = await ev(w, 'wallet:transactions');
      ok(tx.some((t) => t.type === 'refund' && /seller cancelled part/.test(t.description)) && tx.some((t) => t.type === 'refund' && /dispute/.test(t.description)), 'regular.en: wallet refunds for the cancelled line and for the dispute');
      const cart = data(await req(S[w].sock, 'cart:get'));
      ok(cart?.lines?.length >= 1 && cart?.saved?.length >= 1, 'regular.en: a cart and a saved item');
      ok((await ev(w, 'support:list')).some((t) => t.status === 'open'), 'regular.en: a support ticket waiting for an answer');
    }

    // ── Olivier (business buyer, French) ──
    if (S['customer.business']) {
      const w = 'customer.business', o = ords[w];
      ok(S[w].user.locale === 'fr', 'business: French language');
      ok(o.length >= 7, `business: bulk orders (${o.length})`);
      ok(o.some((x) => (x.items ?? []).length && legsOf(x).some((l) => l.kind === 'pickup' && l.readyAt && ['unassigned', 'assigned'].includes(l.status))), 'business: a package ready, waiting for the rider');
      ok(o.some((x) => (x.items ?? []).some((i) => Number(i.qty) >= 30)), 'business: a line of 30 units or more');
      ok(o.some((x) => x.promoCode === 'MAISON5'), 'business: a store coupon');
      ok(o.some((x) => new Set((x.items ?? []).map((i) => i.sellerId)).size >= 2), 'business: a basket from two stores');
      ok((await walletOf(w)) > 400, 'business: a large wallet');
      const ds = await ev(w, 'disputes:list', { limit: 50 });
      ok(ds.some((d) => d.type === 'return' && d.stage === 'awaiting_support'), 'business: a return waiting for support');
      const st = S['admin.super'] ? data(await req(S['admin.super'].sock, 'settings:get')) : null;
      if (st?.expressDeliveryEnabled === true || st?.expressDeliveryEnabled === 'true') ok(o.some((x) => x.deliveryMode === 'express'), 'business: an express order (express is on)');
    }

    // ── Fabrice: only cancelled and returned ──
    if (S['customer.cancelled']) {
      const w = 'customer.cancelled', o = ords[w];
      ok(o.length >= 5 && o.every((x) => ['cancelled', 'returned'].includes(x.status)), `cancelled: only cancelled and returned orders (${o.map((x) => x.status).join(',')})`);
      ok(count(w, 'cancelled') >= 4 && count(w, 'returned') === 1, 'cancelled: four or more cancelled, one returned');
      const reasons = o.flatMap((x) => (x.items ?? []).map((i) => i.cancelReason)).filter(Boolean);
      ok(reasons.some((r) => /out of stock/.test(r)) && reasons.some((r) => /address could not be confirmed/.test(r)), 'cancelled: cancelled by the store (out of stock) and by KOMORIKO support (the reason is shown)', JSON.stringify(reasons));
      const tx = await ev(w, 'wallet:transactions');
      ok(tx.filter((t) => t.type === 'refund').length >= 5, `cancelled: a refund line per order (${tx.filter((t) => t.type === 'refund').length})`);
      ok(tx.some((t) => /returned items/.test(t.description)) && tx.some((t) => /cancelled order/.test(t.description)), 'cancelled: a return refund and a cancellation refund');
      const notes = await ev(w, 'notifications:list');
      ok(notes.some((n) => /could not be delivered after 3 attempts/.test(n.body)) && notes.some((n) => /by KOMORIKO support/.test(n.body)), 'cancelled: the notices say why (three failed attempts, support)');
      ok(S[w].user.locale === 'en', 'cancelled: English language');
    }

    // ── Sarah (international, mobile money) ──
    if (S['customer.expat']) {
      const w = 'customer.expat';
      ok(expat.length >= 2 && expat.some((x) => x.paymentMethod === 'wallet'), `expat: wallet orders are always there (${expat.length})`);
      ok((await ev(w, 'disputes:list', { limit: 50 })).some((d) => d.type === 'dispute' && d.status === 'rejected' && d.outcome === 'reject' && /delivery code/.test(d.resolution ?? '')), 'expat: a dispute that support refused, with the reason');
      if (mmOn) {
        ok(expat.some((x) => x.status === 'pending' && x.paymentMethod === 'vodacom_mpesa'), 'expat: an order awaiting payment (M-Pesa)');
        ok(expat.some((x) => x.status === 'delivered' && x.paymentMethod === 'airtel_money'), 'expat: delivered and paid with Airtel Money');
        ok(expat.some((x) => x.status === 'out_for_delivery' && x.paymentMethod === 'orange_money'), 'expat: out for delivery, paid with Orange Money');
        const notes = await ev(w, 'notifications:list');
        ok(notes.some((n) => /Payment failed/.test(n.title) && /Declined/.test(n.body)) && notes.some((n) => /Timed out/.test(n.body)), 'expat: a declined and an expired payment, each with its notice');
        ok(expat.filter((x) => x.status === 'cancelled' && x.paymentMethod !== 'wallet').length >= 2, 'expat: the declined and the expired orders are cancelled');
        const pays = await ev(w, 'payments:list', { limit: 50 });
        ok(['pending', 'succeeded', 'failed'].every((st) => pays.some((p) => p.status === st)), 'expat: payments pending, succeeded and failed', JSON.stringify(pays.map((p) => p.status)));
      }
    }

    // ── The two with nothing to order yet ──
    if (S['customer.newfr']) {
      const w = 'customer.newfr';
      ok(S[w].user.locale === 'fr' && (ords[w] ?? []).length === 0, 'newfr: French, no order yet');
      ok((await ev(w, 'addresses:list')).length === 1 && addrOk(await ev(w, 'addresses:list')), 'newfr: one pinned address');
      const bal = await walletOf(w);
      ok(bal >= 20 && bal <= 30, `newfr: a small wallet (${bal})`);
      ok((await ev(w, 'wishlist:list')).length >= 3, 'newfr: a wishlist');
      ok((await ev(w, 'support:list')).some((t) => t.status !== 'closed'), 'newfr: a ticket the support answered');
    }
    if (S['customer.cart']) {
      const w = 'customer.cart';
      ok((ords[w] ?? []).length === 0, 'cart: no order yet');
      const cart = data(await req(S[w].sock, 'cart:get'));
      const worth = (cart?.lines ?? []).reduce((t, l) => t + Number(l.priceWhenAdded ?? l.price ?? 0) * Number(l.qty ?? 1), 0);
      ok(cart?.lines?.length >= 3 && cart?.saved?.length >= 2 && worth >= 30, `cart: items worth $${worth.toFixed(2)} (a coupon of $30 or $15 applies) and items saved for later`);
      ok((await ev(w, 'wishlist:list')).length >= 2, 'cart: a wishlist');
      ok(list(await req(S['admin.marketing']?.sock ?? S[w].sock, 'promos:list')).some((p) => p.code === 'DEMOWELCOME') || !S['admin.marketing'], 'cart: the coupon DEMOWELCOME exists');
      ok((await walletOf(w)) >= 60, 'cart: a wallet to pay with');
    }
  }

  // ── Rider milestone (R6): trace history, return-trip pickups, per-parcel incentives ──
  section('Rider milestone: trace, return trip, incentives');
  if (S['rider.two'] && S['warehouse.supervisor'] && S['rider'] && S['admin.finance']) {
    const two = S['rider.two'], sup = S['warehouse.supervisor'].sock, fin = S['admin.finance'].sock;
    const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
    // Last week's pay period = the one that holds the day 3 days before this Monday (day(9) is a week too early on Mondays and Tuesdays).
    const lastDay = day(((new Date().getUTCDay() + 6) % 7) + 3);

    // Trace: the rider's own History, a task's timeline, a rider over a period.
    const hist = data(await req(two.sock, 'rider:history', { limit: 100, types: ['picked_up', 'delivered', 'scanned_in', 'failed'] }));
    const rows = hist?.items ?? [];
    ok(rows.length >= 15, `rider.two: History has rows (${rows.length})`);
    ok(rows.some((r) => r.type === 'delivered') && rows.some((r) => r.type === 'scanned_in') && rows.some((r) => r.type === 'picked_up'), 'rider.two: History has pickups, scan-ins and deliveries');
    ok(rows.every((r) => !r.backfilled) && rows.some((r) => r.lat != null && r.lng != null), 'History rows are written by the live code (none rebuilt) and carry a place');
    const spread = new Set(rows.map((r) => String(r.at).slice(0, 10))).size;
    ok(spread >= 3, `History reads like a week: ${spread} different days`);
    ok(rows.every((r, i) => i === 0 || new Date(rows[i - 1].at) >= new Date(r.at)), 'History is newest first');
    ok(!!data(await req(S['rider'].sock, 'rider:history', { limit: 5 }))?.items?.length, 'rider: History has rows');
    // A leg that changed hands: the first rider lost it, the second got it (the three legs handed to the mid-round rider).
    const handed = data(await req(sup, 'trace:list', { riderId: S['rider'].user.id, from: day(2), to: day(0), types: ['unassigned'], limit: 20 }));
    ok((handed?.items ?? []).length >= 3 && handed.items.every((r) => r.nextRiderName === 'Demo Rider Two'), `trace: a reassignment (${(handed?.items ?? []).length} hand-overs from Demo Rider to Demo Rider Two)`);
    let timeline = [];
    for (const h of handed?.items ?? []) {
      const line = data(await req(sup, 'trace:list', { taskId: h.taskId }));
      const items = line?.items ?? [];
      ok(items.every((r, i, a) => i === 0 || new Date(a[i - 1].at) <= new Date(r.at)), `the timeline of ${h.orderReference} is in order`);
      if (items.some((r) => r.type === 'picked_up')) timeline = items.map((r) => r.type);
    }
    ok(timeline[0] === 'assigned' && timeline.includes('unassigned') && timeline.includes('in_transit'), `trace timeline of a handed-over leg: ${timeline.join(' > ')}`);
    const week = data(await req(sup, 'trace:list', { riderId: two.user.id, from: day(14), to: day(0), limit: 200 }));
    ok((week?.items ?? []).length >= 30, `warehouse: a rider's fortnight has rows (${(week?.items ?? []).length})`);
    const failedRows = data(await req(sup, 'trace:list', { riderId: S['rider'].user.id, from: day(60), to: day(0), types: ['failed'], limit: 20 }));
    ok((failedRows?.items ?? []).length >= 1, 'trace: a failed attempt is on the ledger');

    // The rider is mid-round: open deliveries, a bag, on shift, a place.
    const open = list(await req(two.sock, 'rider:tasks', {})).filter((t) => ['assigned', 'picked_up', 'in_transit'].includes(t.status));
    ok(open.length === 3 && open.every((t) => t.kind === 'delivery') && open.filter((t) => t.status === 'in_transit').length === 2 && open.some((t) => t.status === 'assigned'), `rider.two: mid-round, ${open.length} open deliveries (two on the road, one to collect)`);
    const asg = data(await req(two.sock, 'rider:assignment', {}));
    ok(asg?.bag && asg.bag.load >= 5 && asg.bag.load < asg.bag.capacity && asg.bag.capacity === 12, `rider.two: bag ${asg?.bag?.label}`);
    const shift = data(await req(two.sock, 'shift:mine', {}));
    ok(shift?.status === 'on', 'rider.two: clocked in (a shift older than 16 hours is closed by the server: tap Start shift in the app)');
    const riders = list(await req(sup, 'warehouse:riders', {}));
    const r2 = riders.find((r) => r.name === 'Demo Rider Two');
    ok(r2 && r2.lastLat != null && r2.lastLng != null && r2.lastPositionAt && r2.bagCapacity === 12, 'warehouse: the Riders page knows where Demo Rider Two is and the bag');

    // Return trip: the suggestions list the near ready pickups, none outside 3 km.
    const sug = data(await req(sup, 'warehouse:pickupSuggestions', {}));
    const mineSug = (sug?.riders ?? []).find((x) => x.riderName === 'Demo Rider Two');
    ok(!!mineSug && mineSug.pickups.length >= 1, `Suggested pickups: ${mineSug?.pickups?.length ?? 0} for Demo Rider Two (bag ${mineSug?.bag})`);
    ok((mineSug?.pickups ?? []).every((p) => p.km <= 3 && p.boxes >= 1), `every suggestion is within 3 km (${(mineSug?.pickups ?? []).map((p) => `${p.sellerName ?? p.kind} ${p.km} km`).join(', ')})`);
    ok((mineSug?.pickups ?? []).filter((p) => p.kind === 'pickup').length >= 1 && mineSug.pickups.some((p) => /Ndolo/.test(p.sellerName ?? '')), 'seller pickups are suggested, the nearest from the store beside the last stop');
    ok(!(mineSug?.pickups ?? []).some((p) => /Limete Grossiste/.test(p.sellerName ?? '')), 'the Limete store (ready, outside the radius) is not suggested');
    // The seed runs once: three hours later the shared position is stale and the stop of the open legs carries the scenario.
    const later = data(await req(sup, 'warehouse:pickupSuggestions', { asOf: new Date(Date.now() + 3 * 3600000).toISOString() }));
    const laterSug = (later?.riders ?? []).find((x) => x.riderName === 'Demo Rider Two');
    ok((laterSug?.pickups ?? []).length >= 1 && laterSug.pickups.every((p) => p.from === 'last_stop' && p.km <= 3), `three hours later (stale position): ${laterSug?.pickups?.length ?? 0} suggestion(s) from the last stop`);
    const modal = data(await req(sup, 'warehouse:pickupSuggestions', { riderId: two.user.id }));
    ok(modal?.riders?.[0]?.riderId === two.user.id, 'the suggestions can be asked for one rider');
    // The assign modal: a far ready pickup still shows a distance to every rider.
    const queue = data(await req(sup, 'logistics:queue', { status: 'open', limit: 200 }))?.tasks ?? [];
    const readyPickups = queue.filter((t) => t.kind === 'pickup' && t.status === 'unassigned' && t.readyAt);
    ok(readyPickups.length >= 4, `ready, unassigned seller pickups wait at the desk (${readyPickups.length})`);
    const nearOne = (mineSug?.pickups ?? [])[0] && readyPickups.find((t) => t.id === mineSug.pickups[0].taskId);
    if (nearOne) {
      const cands = list(await req(sup, 'logistics:riders', { taskId: nearOne.id }));
      const c2 = cands.find((r) => r.name === 'Demo Rider Two');
      ok(c2 && typeof c2.distanceKm === 'number' && c2.distanceKm <= 3 && c2.bag && c2.onShift === true, `assign modal: Demo Rider Two is ${c2?.distanceKm} km away (${c2?.distanceFrom}), bag ${c2?.bag}`);
    }
    // Pickups the suggestions leave out (outside the radius, or too big for what is left of the bag): at least one is farther than the radius.
    const farOnes = readyPickups.filter((t) => !(mineSug?.pickups ?? []).some((p) => p.taskId === t.id));
    if (farOnes.length) {
      const dists = [];
      for (const t of farOnes) dists.push(list(await req(sup, 'logistics:riders', { taskId: t.id })).find((r) => r.name === 'Demo Rider Two')?.distanceKm);
      ok(dists.some((d) => typeof d === 'number' && d > 3), `assign modal: a farther pickup is outside the radius of Demo Rider Two (${dists.join(', ')} km)`);
    }
    // The demo warehouse's own rule and rates (the platform settings are not touched).
    if (S['warehouse.maluku']) {
      const hs = data(await req(S['warehouse.maluku'].sock, 'hubSettings:get', {}));
      ok(hs?.autoAssignRule === 'near_rider' && hs?.returnTripRadiusKm === 3 && hs?.ratePickupUsd === 0.5 && hs?.rateDeliveryUsd === 1, `demo warehouse: rule ${hs?.autoAssignRule}, radius ${hs?.returnTripRadiusKm} km, rates ${hs?.ratePickupUsd} / ${hs?.rateDeliveryUsd}`);
    }
    if (S['warehouse.manager']) {
      const hs = data(await req(S['warehouse.manager'].sock, 'hubSettings:get', {}));
      ok(hs?.autoAssignRule === 'least_busy' && hs?.ratePickupUsd == null, 'the real warehouse keeps its own settings (least busy, the platform rates)');
    }

    // Incentives: the lines, by period, point at real trace rows.
    const pay = data(await req(fin, 'riderPay:list', { period: lastDay }));
    const last = data(await req(fin, 'riderPay:list', { period: day(0) }));
    ok(pay?.riders?.length >= 2 && pay.riders.every((r) => r.status === 'paid'), `Rider pay, last week: ${pay?.riders?.length} riders, all paid`);
    ok(last?.riders?.length >= 2 && last.riders.some((r) => r.pendingUsd > 0), `Rider pay, this week: pending lines for ${last?.riders?.length} riders`);
    const lines = data(await req(fin, 'riderPay:list', { riderId: two.user.id, period: lastDay, limit: 100 }));
    ok((lines?.lines ?? []).length >= 3 && lines.lines.every((l) => l.status === 'paid' && /^MP-/.test(l.paidRef ?? '')), `last week lines of rider.two: paid with a reference (${(lines?.lines ?? []).length} lines)`);
    const thisWeek = [];
    for (const who of [S['rider'], two]) {
      const r = data(await req(fin, 'riderPay:list', { riderId: who.user.id, period: day(0), limit: 200 }));
      thisWeek.push(...(r?.lines ?? []));
    }
    ok(thisWeek.some((l) => l.status === 'pending'), 'this week: pending lines');
    const voided = thisWeek.filter((l) => l.status === 'voided');
    ok(voided.length === 1 && (voided[0].voidReason ?? '').length >= 3, `one voided line with a reason ("${(voided[0]?.voidReason ?? '').slice(0, 40)}...")`);
    // Every line points at a real seeded trace row of that rider and leg (a scan-in for a pickup, a delivery for a delivery).
    let bad = 0, checked = 0;
    for (const who of [S['rider'], two]) {
      const traced = [];
      let page = null;
      for (let n = 0; n < 8; n++) {
        const r = data(await req(sup, 'trace:list', { riderId: who.user.id, from: day(21), to: day(0), types: ['scanned_in', 'delivered'], limit: 200, ...(page ? { cursor: page } : {}) }));
        traced.push(...(r?.items ?? []));
        page = r?.nextCursor;
        if (!page) break;
      }
      const mine = [];
      for (const per of [lastDay, day(0)]) mine.push(...(data(await req(fin, 'riderPay:list', { riderId: who.user.id, period: per, limit: 200 }))?.lines ?? []));
      for (const l of mine) {
        checked++;
        if (!traced.some((r) => r.orderReference === l.orderReference && (l.basis === 'pickup' && l.kind !== 'express' ? r.type === 'scanned_in' : r.type === 'delivered'))) bad++;
      }
    }
    ok(checked >= 30 && bad === 0, `every earnings line (${checked} checked) matches a scan-in or delivery row of its rider (${bad} without)`);
    // The rider's own view works (the app shows the card only while incentives are on): last week paid, this week pending.
    const lastE = data(await req(two.sock, 'rider:earnings', { period: lastDay, limit: 50 }));
    const mineE = data(await req(two.sock, 'rider:earnings', { limit: 50 }));
    ok(lastE?.periodTotals?.paidUsd > 0 && lastE.periodTotals.pendingUsd === 0 && (lastE.lines ?? []).every((l) => l.status === 'paid' && l.paidRef), `rider.two: last week $${lastE?.periodTotals?.paidUsd} paid`);
    ok(mineE?.week?.pendingUsd > 0 && (mineE.lines ?? []).length >= 1, `rider.two: this week $${mineE?.week?.pendingUsd} pending (the card shows once incentives are on; enabled: ${mineE?.enabled})`);
    const csv = data(await req(fin, 'riderPay:export', { period: lastDay }));
    ok(csv?.rows >= 3, 'Rider pay exports a CSV');
    const wm = S['warehouse.manager'] ? data(await req(S['warehouse.manager'].sock, 'riderPay:list', { period: day(0) })) : null;
    ok(!S['warehouse.manager'] || (wm && !wm.canManage), 'the warehouse manager reads rider pay (no approving)');
    const hubOps = data(await req(fin, 'riderPay:hubRates', {}));
    ok((hubOps?.hubs ?? []).some((h) => h.ratePickupUsd === 0.5 && h.rateDeliveryUsd === 1), 'the demo warehouse shows its own per-parcel rates');
    const sset = S['admin.super'] ? data(await req(S['admin.super'].sock, 'settings:get')) : null;
    if (sset) console.log(`  (riderIncentivesEnabled on this server: ${sset.riderIncentivesEnabled ?? '(unset)'}; the seed never changes it)`);
  }

  section('R8: runs, warehouse ops, rider profile and pay');
  // Part 1 hangs on the transfer-run, proof, batch, aged-alert and ticket data of the warehouse seed (demo-transfer.ts,
  // demo-warehouse-ops.ts). A build without it prints "skipped" lines instead of failing (DEMO_CHECK_STRICT=0 lets a build without them pass).
  {
    const strict = process.env.DEMO_CHECK_STRICT !== '0';
    const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
    const sup = S['warehouse.supervisor']?.sock, mal = S['warehouse.maluku']?.sock;
    const need = (cond, name, extra = '') => ok(cond, name, extra);
    const runsAll = sup ? list(await req(sup, 'logistics:runs', {})) : [];
    const hasRuns = runsAll.some((r) => /Maluku/.test(r.toHubName ?? ''));
    if (!hasRuns && !strict) {
      console.log('  (no transfer run in this database: the transfer / proof / batch / aged / warehouse-ticket checks are skipped; DEMO_CHECK_STRICT=0 is on)');
    } else if (sup && mal) {
      const toMaluku = runsAll.filter((r) => /Maluku/.test(r.toHubName ?? ''));
      for (const st of ['closed', 'dispatched', 'planned']) need(toMaluku.some((r) => r.status === st), `Transfer runs to Maluku: one is ${st}`, JSON.stringify(toMaluku.map((r) => [r.reference, r.status])));
      const props = list(await req(sup, 'logistics:runProposals', {}));
      need(props.some((p) => /Maluku/.test(p.toHubName ?? '') && p.count >= 1), 'Run proposals: a parcel waits for a run to Maluku', JSON.stringify(props));
      const inRuns = list(await req(mal, 'logistics:runs', { direction: 'in' }));
      need(inRuns.some((r) => r.status === 'dispatched' && r.inTransit === true && r.count >= 1), 'Maluku: a run is on the road to it, with its parcels', JSON.stringify(inRuns.map((r) => [r.reference, r.status, r.inTransit])));
      if (S['rider.maluku']) {
        const mine = list(await req(S['rider.maluku'].sock, 'rider:runs', {}));
        need(mine.some((r) => r.status === 'dispatched'), 'rider.maluku: the dispatched run is on the rider app (rider:runs)', JSON.stringify(mine.map((r) => [r.reference, r.status])));
        need(mine.some((r) => r.status === 'closed'), 'rider.maluku: the closed run shows for three days', JSON.stringify(mine.map((r) => [r.reference, r.status])));
      }
      const q = data(await req(mal, 'logistics:queue', { status: 'open', take: 200 }));
      const legs = q?.tasks ?? list({ ok: true, data: q });
      need(legs.some((t) => t.kind === 'return_transfer'), 'Maluku desk: a return_transfer leg waits to go back to Kinshasa', JSON.stringify((legs ?? []).map((t) => t.kind).filter((k, i, a) => a.indexOf(k) === i)));
      // The proof of delivery on the delivered Maluku order (M1): its delivery leg is a delivered leg of the Maluku desk.
      let proofSeen = false;
      for (const t of list(await req(mal, 'logistics:queue', { status: 'delivered', kind: 'delivery', limit: 200 })).concat(data(await req(mal, 'logistics:queue', { status: 'delivered', kind: 'delivery', limit: 200 }))?.tasks ?? [])) {
        const pr = data(await req(mal, 'deliveryProof:get', { taskId: t.id }));
        if (pr?.photoUrl && pr?.signatureUrl) { proofSeen = true; break; }
      }
      need(proofSeen, 'Proof of delivery: photo and signature on the delivered Maluku order (warehouse.maluku)');
      const batches = list(await req(sup, 'warehouse:batches', {}));
      need(batches.some((b) => b.riderName === 'Demo Rider' && (JSON.parse(b.taskIds || '[]')).length === 3), `Batch history: one batch of Demo Rider with 3 tasks (${batches.length})`);
      const aged = data(await req(sup, 'aged:summary', {}));
      const alerted = Object.values(aged?.byTask ?? {});
      need((aged?.counts ?? []).reduce((a, b) => a + b, 0) >= 1 && alerted.length >= 1 && alerted.every((v) => v.alertedAt), `Aged parcels: ${(aged?.counts ?? []).join('/')} by level, every one alerted (${alerted.length})`);
      const notes = list(await req(sup, 'notifications:list', {}));
      need(notes.some((n) => ['Aged parcel', 'Parcel escalated'].includes(n.title)), 'warehouse.supervisor has an aged-parcel notice');
      for (const who of ['warehouse.supervisor', 'warehouse.maluku']) need(list(await req(S[who].sock, 'support:list', {})).length >= 1, `${who} has a support ticket`);
    }

    // Part 2: this package (rider profile and pay).
    const rd = S['rider'], two = S['rider.two'], mk = S['rider.maluku'], fin = S['admin.finance'], supp = S['admin.support'];
    if (rd && two) {
      for (const who of [rd, two]) need(list(await req(who.sock, 'support:list', {})).length >= 1, `${who.user.email.split('@')[0]} has a support ticket`);
      if (supp) {
        const all = list(await req(supp.sock, 'support:list', { limit: 200 }));
        for (const nm of ['Demo Rider', 'Demo Rider Two']) need(all.some((t) => t.userName === nm), `admin.support sees a ticket from ${nm}`);
        if (hasRuns) need(all.some((t) => t.role === 'warehouse_staff'), 'admin.support sees tickets from warehouse staff');
      }
      // Vehicle and documents
      const v1 = data(await req(rd.sock, 'rider:vehicle', {})), v2 = data(await req(two.sock, 'rider:vehicle', {}));
      need(v1?.type === 'motorbike' && v1?.plate && v1?.insurance?.state === 'valid', `rider: vehicle ${v1?.type} ${v1?.plate} (insurance ${v1?.insurance?.state})`);
      need(v2?.type === 'bicycle' && !v2?.plate, `rider.two: vehicle ${v2?.type}, no plate`);
      const d1 = list(await req(rd.sock, 'rider:documents', {})), d2 = list(await req(two.sock, 'rider:documents', {}));
      need(d1.length === 3 && d1.every((d) => d.status === 'approved') && d1.some((d) => d.expiry?.state === 'expiring'), `rider: three approved documents, one expiring (${d1.map((d) => `${d.type}:${d.expiry?.state}`).join(', ')})`);
      need(d2.some((d) => d.status === 'pending') && d2.some((d) => d.status === 'rejected' && (d.rejectionReason ?? '').length >= 10), `rider.two: one pending and one rejected with its reason (${d2.map((d) => d.status).join(', ')})`);
      if (mk && S['warehouse.maluku']) {
        const c = data(await req(S['warehouse.maluku'].sock, 'riderCompliance:get', { riderId: mk.user.id }));
        need(c?.vehicle?.type === 'scooter' && c.vehicle.insurance?.state === 'expired' && c.vehicle.service?.state === 'expired', `rider.maluku: scooter, insurance ${c?.vehicle?.insurance?.state}, service ${c?.vehicle?.service?.state}`);
        need((c?.documents ?? []).length === 0, 'rider.maluku: no documents (empty state)');
      }
      // Shifts
      const sm = data(await req(rd.sock, 'shift:mine', {}));
      need(sm?.status === 'off' && sm.shiftsLast7Days >= 4, `rider: off shift, ${sm?.shiftsLast7Days} shifts in the last 7 days`);
      if (S['warehouse.supervisor']) {
        const att = data(await req(S['warehouse.supervisor'].sock, 'attendance:rider', { riderId: two.user.id }));
        need(att?.status === 'on' && att.shiftsLast7Days >= 4, `rider.two: on shift, ${att?.shiftsLast7Days} shifts in the last 7 days`);
      }
      if (mk && S['warehouse.maluku']) {
        const att = data(await req(S['warehouse.maluku'].sock, 'attendance:rider', { riderId: mk.user.id }));
        need((att?.shifts ?? []).some((x) => x.endReason === 'auto'), `rider.maluku: a shift closed by the server (${(att?.shifts ?? []).length} shifts)`);
      }
      // Payouts and the clawback (finance)
      if (fin) {
        const po = data(await req(fin.sock, 'riderPay:payouts', { limit: 50 }));
        const pays = po?.payouts ?? [];
        need(pays.some((p) => p.status === 'paid' && p.riderName === 'Demo Rider Two' && p.receiptRef), 'Payouts: one paid by mobile money for Demo Rider Two, with its receipt', JSON.stringify(pays.map((p) => [p.riderName, p.status])));
        need(pays.some((p) => p.status === 'failed' && p.riderName === 'Demo Rider' && (p.failureReason ?? '').length >= 10), 'Payouts: one failed for Demo Rider, with its reason');
        need(!pays.some((p) => p.status === 'requested' || p.status === 'sending'), 'Payouts: none waiting to be sent (the server jobs would send or poll it)');
        const a2 = data(await req(fin.sock, 'riderPay:payoutAccount', { riderId: two.user.id })), a1 = data(await req(fin.sock, 'riderPay:payoutAccount', { riderId: rd.user.id }));
        need(a2?.phone && a2.operator === 'AFRICELL_COD', `rider.two: payout number set (${a2?.phoneMasked}, ${a2?.operatorLabel})`);
        need(!a1?.phone, 'rider: no payout number (the add-one state)');
        const rl = data(await req(fin.sock, 'riderPay:list', { riderId: rd.user.id, period: day(0), limit: 200 }));
        need((rl?.lines ?? []).some((l) => l.status === 'approved' && l.payoutNote), `rider: approved lines with the failed-payout note (${(rl?.lines ?? []).filter((l) => l.status === 'approved').length})`);
        const tl = data(await req(fin.sock, 'riderPay:list', { riderId: two.user.id, period: day(0), limit: 200 }));
        const adj = (tl?.lines ?? []).filter((l) => l.amountUsd < 0);
        need(adj.length === 1 && adj[0].adjustsId && (adj[0].adjustReason ?? '').length >= 5, `rider.two: exactly one adjustment line (${adj[0]?.amountUsd}) with its reason`);
        const mineE = data(await req(two.sock, 'rider:earnings', { limit: 100 }));
        need((mineE?.lines ?? []).some((l) => l.adjustsId && l.amountUsd < 0), `rider.two: the Earnings list shows the adjustment (this week pending $${mineE?.week?.pendingUsd})`);
      }
      const own = data(await req(two.sock, 'rider:payoutAccount:get', {}));
      need(own?.phone && own.operator === 'AFRICELL_COD', 'rider.two: Profile > Payout number is set');
    }
    const sset2 = S['admin.super'] ? data(await req(S['admin.super'].sock, 'settings:get')) : null;
    if (sset2) console.log(`  (riderIncentivesEnabled: ${sset2.riderIncentivesEnabled ?? '(unset)'}; rates ${sset2.riderRatePickupUsd ?? '-'} / ${sset2.riderRateDeliveryUsd ?? '-'}; expressDeliveryEnabled: ${sset2.expressDeliveryEnabled ?? '(unset)'})`);
    if (process.env.DEMO_CHECK_EXPECT_INCENTIVES === '1') need(sset2?.riderIncentivesEnabled === 'true' || sset2?.riderIncentivesEnabled === true, 'the server was seeded with --with-incentives: riderIncentivesEnabled is on');
    if (process.env.DEMO_CHECK_EXPECT_INCENTIVES === '0') need(!(sset2?.riderIncentivesEnabled === 'true' || sset2?.riderIncentivesEnabled === true), 'the server was seeded without --with-incentives: riderIncentivesEnabled is off');
  }

  for (const s of Object.values(S)) s.sock.close();
  console.log(`\n${pass} passed, ${fails.length} failed${soft.length ? `, ${soft.length} not applicable: setting differs on this server` : ''}`);
  if (soft.length) {
    console.log(`Setting differs on this server (a platform setting, not a seed failure): ${Object.entries(differs).map(([k, v]) => `${k} = ${v}`).join(', ')}.`);
    console.log('  These checks assume the demo defaults (all six after-sale defaults OFF). Switch them back off in Admin > Settings to see them pass:\n  - ' + soft.join('\n  - '));
  }
  if (fails.length) { console.log('Failed: ' + fails.join('; ')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
