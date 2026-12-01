import { ParcelGroup, ParcelGroupOrder, AuditLog, CaseSellerMessage, Dispute, DisputeMessage, Conversation, ConversationMessage, Parcel, ParcelScan, Translation, WarehouseBatch } from '../entities';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import {
  ENTITIES,
  Notification,
  Order,
  OrderItem,
  Product,
  Review,
  Seller,
  User,
  WalletTransaction,
  Hub,
  DeliveryTask,
  Category,
  Payment,
  RefreshToken,
  Setting,
  DeliveryTaskEvent,
  RiderEarning,
  RiderShift,
  HubOpsSettings,
  RiderVehicle,
  RiderDocument,
  RiderPayout,
  DeliveryProof,
  OrderRequest,
  PrivateFile,
} from '../entities';
import { removeDemo, planRemoval } from './demo-remove-core';
import { DEMO_HUB_NAME } from './demo-common';
import { DEMO_ACCOUNTS } from './demo-accounts';
import { loadManifest } from './demo-images';

/** The removal finds the demo through the demo e-mail domain and deletes only what belongs to those users. */
describe('demo removal', () => {
  let ds: DataSource;
  const dirs = { up: '', priv: '' };

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: ENTITIES,
      synchronize: true,
    });
    await ds.initialize();
    dirs.up = mkdtempSync(join(tmpdir(), 'demo-up-'));
    dirs.priv = mkdtempSync(join(tmpdir(), 'demo-priv-'));
  });
  afterEach(async () => ds.destroy());

  const user = (email: string, role: User['role'], name: string) =>
    ds.getRepository(User).save(
      ds.getRepository(User).create({
        email,
        emailHash: `h-${email}`,
        passwordHash: 'x',
        name,
        role,
      }),
    );

  async function world() {
    const cat = await ds
      .getRepository(Category)
      .save(ds.getRepository(Category).create({ name: 'Grocery' }));
    const realAdmin = await user('boss@company.com', 'admin', 'Boss');
    const realCustomer = await user(
      'buyer@gmail.com',
      'customer',
      'Real Buyer',
    );
    const realOwner = await user('shop@gmail.com', 'seller', 'Real Owner');
    const realSeller = await ds.getRepository(Seller).save(
      ds.getRepository(Seller).create({
        name: 'Real Store',
        userId: realOwner.id,
        status: 'approved',
      }),
    );
    const realProduct = await ds.getRepository(Product).save(
      ds.getRepository(Product).create({
        name: 'Real thing',
        price: 5,
        categoryId: cat.id,
        sellerId: realSeller.id,
        rating: 5,
        reviewsCount: 1,
      }),
    );
    const mkOrder = async (
      customerId: string,
      ref: string,
      productId: string,
      sellerId: string,
    ) =>
      ds.getRepository(Order).save(
        ds.getRepository(Order).create({
          reference: ref,
          customerId,
          customerName: 'x',
          status: 'confirmed',
          paymentMethod: 'wallet',
          totalUsd: 5,
          items: [
            Object.assign(new OrderItem(), {
              productId,
              productName: 'p',
              variant: 'Default',
              qty: 1,
              priceUsd: 5,
              sellerId,
              sellerName: 's',
              fulfilment: 'open',
            }),
          ],
        }),
      );
    const realOrder = await mkOrder(
      realCustomer.id,
      'KOM-REAL',
      realProduct.id,
      realSeller.id,
    );
    await ds.getRepository(Notification).save(
      ds.getRepository(Notification).create({
        role: 'admin',
        title: 'New order',
        body: 'real',
        entityId: realOrder.id,
      }),
    );
    await ds.getRepository(WalletTransaction).save(
      ds.getRepository(WalletTransaction).create({
        userId: realCustomer.id,
        type: 'topup',
        amount: 5,
        balance: 5,
        description: 'real',
      }),
    );

    const dCust = await user(
      'customer.full@demo.komoriko.test',
      'customer',
      'Demo Customer',
    );
    const dOwner = await user(
      'seller.a@demo.komoriko.test',
      'seller',
      'Demo Owner',
    );
    const dSeller = await ds.getRepository(Seller).save(
      ds.getRepository(Seller).create({
        name: 'Demo Store',
        userId: dOwner.id,
        status: 'approved',
      }),
    );
    const dProduct = await ds.getRepository(Product).save(
      ds.getRepository(Product).create({
        name: 'Demo thing',
        price: 5,
        categoryId: cat.id,
        sellerId: dSeller.id,
      }),
    );
    const dOrder = await mkOrder(dCust.id, 'KOM-DEMO', dProduct.id, dSeller.id);
    const demoOnReal = await mkOrder(
      dCust.id,
      'KOM-DEMO2',
      realProduct.id,
      realSeller.id,
    );
    await ds.getRepository(Notification).save(
      ds.getRepository(Notification).create({
        role: 'admin',
        title: 'New order',
        body: 'demo',
        entityId: dOrder.id,
      }),
    );
    await ds.getRepository(Review).save(
      ds.getRepository(Review).create({
        productId: realProduct.id,
        userId: dCust.id,
        author: 'd',
        rating: 1,
        text: 'demo review on a real product',
      }),
    );
    await ds
      .getRepository(Hub)
      .save(
        ds.getRepository(Hub).create({ name: DEMO_HUB_NAME, city: 'Kinshasa' }),
      );
    writeFileSync(join(dirs.up, 'keep.jpg'), 'x');
    return {
      realProduct,
      realOrder,
      dOrder,
      demoOnReal,
      dProduct,
      realCustomer,
      dCust,
    };
  }

  it('lists the demo rows and deletes nothing without --yes', async () => {
    await world();
    const res = await removeDemo(ds, {
      yes: false,
      uploadDir: dirs.up,
      privateDir: dirs.priv,
    });
    expect(res.deleted).toEqual([]);
    expect(res.counts.find(([t]) => t === 'users')?.[1]).toBe(3 - 1); // two demo accounts (customer, owner)
    expect(await ds.getRepository(User).count()).toBe(5);
  });

  it('removes only the demo, keeps every real row, and recomputes a real product that had a demo review', async () => {
    const w = await world();
    const before = {
      realOrders: await ds
        .getRepository(Order)
        .count({ where: { customerId: w.realCustomer.id } }),
    };
    const res = await removeDemo(ds, {
      yes: true,
      uploadDir: dirs.up,
      privateDir: dirs.priv,
    });
    expect(res.blockers).toEqual([]);
    expect(await ds.getRepository(User).count()).toBe(3); // admin, real customer, real owner
    expect(
      await ds
        .getRepository(Order)
        .count({ where: { customerId: w.realCustomer.id } }),
    ).toBe(before.realOrders);
    expect(await ds.getRepository(Order).count()).toBe(1);
    expect(await ds.getRepository(Product).count()).toBe(1);
    expect(await ds.getRepository(Seller).count()).toBe(1);
    expect(await ds.getRepository(Hub).count()).toBe(0);
    expect(await ds.getRepository(Review).count()).toBe(0);
    expect(await ds.getRepository(WalletTransaction).count()).toBe(1);
    const notices = await ds.getRepository(Notification).find();
    expect(notices.map((n) => n.body)).toEqual(['real']);
    const p = await ds
      .getRepository(Product)
      .findOneOrFail({ where: { id: w.realProduct.id } });
    expect([p.rating, p.reviewsCount]).toEqual([0, 0]);
    expect(existsSync(join(dirs.up, 'keep.jpg'))).toBe(true); // not a demo file
  });

  it('gives every demo customer a drawn avatar of the manifest, and removes those pictures with the account (a real customer\'s own picture stays)', async () => {
    const manifest = loadManifest();
    for (const a of DEMO_ACCOUNTS.filter((x) => x.role === 'customer')) {
      expect(a.avatar).toBeDefined();
      expect(manifest.some((m) => m.file === a.avatar && m.kind === 'avatar')).toBe(true);
    }
    const vip = manifest.find((m) => m.file === 'avatar-customer.vip.jpg')!;
    const own = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg';
    writeFileSync(join(dirs.up, `${vip.uuid}.jpg`), 'x');
    writeFileSync(join(dirs.up, own), 'x');
    const demo = await user('customer.vip@demo.komoriko.test', 'customer', 'Marie-Claire Tshimanga');
    const real = await user('someone@gmail.com', 'customer', 'Someone');
    await ds.getRepository(User).update({ id: demo.id }, { avatar: `http://localhost:3041/uploads/${vip.uuid}.jpg` });
    await ds.getRepository(User).update({ id: real.id }, { avatar: `http://localhost:3041/uploads/${own}` });
    const res = await removeDemo(ds, { yes: true, uploadDir: dirs.up, privateDir: dirs.priv, manifestNames: manifest.map((m) => `${m.uuid}.jpg`) });
    expect(res.blockers).toEqual([]);
    expect(existsSync(join(dirs.up, `${vip.uuid}.jpg`))).toBe(false);
    expect(existsSync(join(dirs.up, own))).toBe(true);
    expect(await ds.getRepository(User).count()).toBe(1);
  });

  it('removes the label sets (parcel groups) of the demo customers and their order memberships, and keeps a real customer\'s', async () => {
    const w = await world();
    const groups = ds.getRepository(ParcelGroup);
    const links = ds.getRepository(ParcelGroupOrder);
    const make = async (customerId: string, orderId: string, key: string) => {
      const g = await groups.save(groups.create({ sellerKey: null, customerId, dayKey: '2026-11-01', daySeq: 1, addressKey: key, groupKey: key }));
      await links.save(links.create({ groupId: g.id, orderId }));
    };
    const demoOrder = await ds.getRepository(Order).findOneOrFail({ where: { customerId: w.dCust.id } });
    const realOrder = await ds.getRepository(Order).findOneOrFail({ where: { customerId: w.realCustomer.id } });
    await make(w.dCust.id, demoOrder.id, 'demo-key');
    await make(w.realCustomer.id, realOrder.id, 'real-key');
    const res = await removeDemo(ds, { yes: true, uploadDir: dirs.up, privateDir: dirs.priv });
    expect(res.blockers).toEqual([]);
    expect(await groups.count()).toBe(1);
    expect(await links.count()).toBe(1);
    expect((await groups.findOneOrFail({ where: {} })).customerId).toBe(w.realCustomer.id);
  });

  it('removes the other-language rows of demo chat messages and reviews (keyed by message and review id), and keeps a real chat\'s', async () => {
    const w = await world();
    const dSeller = await ds.getRepository(Seller).findOneOrFail({ where: { name: 'Demo Store' } });
    const realSeller = await ds.getRepository(Seller).findOneOrFail({ where: { name: 'Real Store' } });
    const chat = async (buyer: { id: string; name: string }, sellerId: string, text: string) => {
      const conv = await ds.getRepository(Conversation).save(
        ds.getRepository(Conversation).create({ buyerId: buyer.id, buyerName: buyer.name, sellerId, contextKey: `k-${text}`, lastMessagePreview: text }),
      );
      return ds.getRepository(ConversationMessage).save(
        ds.getRepository(ConversationMessage).create({ conversationId: conv.id, senderId: buyer.id, senderSide: 'buyer', senderName: buyer.name, text }),
      );
    };
    const demoMsg = await chat(w.dCust, dSeller.id, 'Hello');
    const realMsg = await chat(w.realCustomer, realSeller.id, 'Hi');
    const rows = ds.getRepository(Translation);
    const author = (type: Translation['entityType'], id: string) =>
      rows.save(rows.create({ entityType: type, entityId: id, field: 'text', locale: 'fr', value: 'Bonjour', origin: 'author', sourceLang: 'en', sourceHash: 'h' }));
    await author('chat_message', demoMsg.id);
    await author('chat_message', realMsg.id);
    const res = await removeDemo(ds, { yes: true, uploadDir: dirs.up, privateDir: dirs.priv });
    expect(res.blockers).toEqual([]);
    expect((await rows.find()).map((r) => r.entityId)).toEqual([realMsg.id]);
  });

  it('removes the private seller <-> support threads of the demo cases (and their other-language rows), the store override with the store, and keeps a real store\'s thread', async () => {
    const w = await world();
    const dSeller = await ds.getRepository(Seller).findOneOrFail({ where: { name: 'Demo Store' } });
    const realSeller = await ds.getRepository(Seller).findOneOrFail({ where: { name: 'Real Store' } });
    await ds.getRepository(Seller).update({ id: dSeller.id }, { afterSaleAccess: '{"returns":true}' });
    const ret = (customerId: string, sellerId: string, ref: string, orderId: string) =>
      ds.getRepository(Dispute).save(ds.getRepository(Dispute).create({ reference: ref, orderId, orderReference: ref, customerId, customerName: 'x', type: 'return', reason: 'because', sellerId }));
    const dCase = await ret(w.dCust.id, dSeller.id, 'RET-DEMO', w.dOrder.id);
    const realCase = await ret(w.realCustomer.id, realSeller.id, 'RET-REAL', w.realOrder.id);
    const msgs = ds.getRepository(CaseSellerMessage);
    const say = (c: Dispute, sellerId: string, text: string) =>
      msgs.save(msgs.create({ caseKind: 'return', caseId: c.id, sellerId, authorId: null, authorName: 'n', authorSide: 'seller', text }));
    const dm = ds.getRepository(DisputeMessage);
    const customerMsg = await dm.save(dm.create({ disputeId: dCase.id, authorId: w.dCust.id, authorName: 'x', role: 'customer', text: 'Hello support' }));
    const demoMsg = await say(dCase, dSeller.id, 'Where is it?');
    const realMsg = await say(realCase, realSeller.id, 'Where is mine?');
    const rows = ds.getRepository(Translation);
    await rows.save(rows.create({ entityType: 'dispute_message', entityId: customerMsg.id, field: 'text', locale: 'fr', value: 'Bonjour', origin: 'author', sourceLang: 'en', sourceHash: 'h' }));
    for (const m of [demoMsg, realMsg]) {
      await rows.save(rows.create({ entityType: 'case_seller_message', entityId: m.id, field: 'text', locale: 'fr', value: 'Où est-il ?', origin: 'author', sourceLang: 'en', sourceHash: 'h' }));
    }
    const res = await removeDemo(ds, { yes: true, uploadDir: dirs.up, privateDir: dirs.priv });
    expect(res.blockers).toEqual([]);
    expect((await msgs.find()).map((m) => m.id)).toEqual([realMsg.id]);
    expect((await rows.find({ where: { entityType: 'case_seller_message' } })).map((r) => r.entityId)).toEqual([realMsg.id]);
    expect(await rows.count({ where: { entityType: 'dispute_message' } })).toBe(0);
    expect(await ds.getRepository(Seller).count({ where: { id: dSeller.id } })).toBe(0);
  });

  it('refuses while a real order contains a demo product, and deletes nothing', async () => {
    const w = await world();
    const d = await ds
      .getRepository(User)
      .findOneOrFail({ where: { name: 'Real Buyer' } });
    const sellerA = await ds
      .getRepository(Seller)
      .findOneOrFail({ where: { name: 'Demo Store' } });
    await ds.getRepository(Order).save(
      ds.getRepository(Order).create({
        reference: 'KOM-REAL2',
        customerId: d.id,
        customerName: 'x',
        status: 'confirmed',
        paymentMethod: 'wallet',
        totalUsd: 5,
        items: [
          Object.assign(new OrderItem(), {
            productId: w.dProduct.id,
            productName: 'p',
            variant: 'Default',
            qty: 1,
            priceUsd: 5,
            sellerId: sellerA.id,
            sellerName: 's',
            fulfilment: 'open',
          }),
        ],
      }),
    );
    const res = await removeDemo(ds, {
      yes: true,
      uploadDir: dirs.up,
      privateDir: dirs.priv,
    });
    expect(res.blockers[0]).toMatch(/KOM-REAL2/);
    expect(res.deleted).toEqual([]);
    expect(await ds.getRepository(User).count()).toBe(5);
  });

  it('removes the rider milestone rows (trace ledger, incentive lines with their audit lines, shifts, the demo warehouse rule and rates) and keeps a real rider\'s', async () => {
    const w = await world();
    const demoHub = await ds.getRepository(Hub).findOneOrFail({ where: { name: DEMO_HUB_NAME } });
    const demoRider = await user('rider.two@demo.komoriko.test', 'rider', 'Demo Rider Two');
    const realRider = await user('rider@company.com', 'rider', 'Real Rider');
    const realHub = await ds.getRepository(Hub).save(ds.getRepository(Hub).create({ name: 'Entrepôt Kinshasa', city: 'Kinshasa' }));
    const tasks = ds.getRepository(DeliveryTask);
    const demoTask = await tasks.save(tasks.create({ orderId: w.dOrder.id, orderReference: 'KOM-DEMO', kind: 'delivery', status: 'delivered', riderId: demoRider.id, hubId: realHub.id }));
    const events = ds.getRepository(DeliveryTaskEvent);
    const row = (taskId: string, orderId: string, ref: string, riderId: string | null, hubId: string | null, type: DeliveryTaskEvent['type']) =>
      events.save(events.create({ taskId, orderId, orderReference: ref, kind: 'delivery', type, riderId, hubId, parcelCount: 1, at: new Date() }));
    const demoRows = [await row(demoTask.id, w.dOrder.id, 'KOM-DEMO', demoRider.id, realHub.id, 'assigned'), await row(demoTask.id, w.dOrder.id, 'KOM-DEMO', demoRider.id, realHub.id, 'delivered')];
    await row('real-task', 'real-order', 'KOM-REAL', realRider.id, realHub.id, 'delivered');
    const earnings = ds.getRepository(RiderEarning);
    const line = (traceEventId: string, riderId: string, taskId: string, ref: string) =>
      earnings.save(earnings.create({ riderId, hubId: realHub.id, traceEventId, taskId, orderReference: ref, kind: 'delivery', basis: 'delivery', parcels: 1, rateUsd: 1, amountUsd: 1, status: 'paid', periodStart: new Date(), periodEnd: new Date(), earnedAt: new Date() }));
    const demoLine = await line(demoRows[1].id, demoRider.id, demoTask.id, 'KOM-DEMO');
    await line('real-event', realRider.id, 'real-task', 'KOM-REAL');
    await ds.getRepository(AuditLog).save(ds.getRepository(AuditLog).create({ actor: 'Real Finance', role: 'admin_finance', action: 'rider.pay.paid', entity: 'rider_earning', entityId: demoLine.id, detail: '1 line(s) · $1.00 · ref MP-1' }));
    await ds.getRepository(AuditLog).save(ds.getRepository(AuditLog).create({ actor: 'Real Finance', role: 'admin_finance', action: 'rider.pay.paid', entity: 'rider_earning', entityId: 'real-line', detail: 'real' }));
    const shifts = ds.getRepository(RiderShift);
    await shifts.save(shifts.create({ riderId: demoRider.id, openRiderId: demoRider.id, hubId: realHub.id, startedAt: new Date(), breakMinutes: 0 }));
    await shifts.save(shifts.create({ riderId: realRider.id, openRiderId: realRider.id, hubId: realHub.id, startedAt: new Date(), breakMinutes: 0 }));
    const ops = ds.getRepository(HubOpsSettings);
    await ops.save(ops.create({ hubId: demoHub.id, autoAssignRule: 'near_rider', ratePickupUsd: 0.5, rateDeliveryUsd: 1 }));
    await ops.save(ops.create({ hubId: realHub.id, autoAssignRule: 'least_busy' }));

    const plan = await planRemoval(ds);
    const counted = Object.fromEntries(plan.counts);
    expect([counted['delivery_task_events'], counted['rider_earnings'], counted['rider_shifts']]).toEqual([2, 1, 1]);
    const res = await removeDemo(ds, { yes: true, uploadDir: dirs.up, privateDir: dirs.priv });
    expect(res.blockers).toEqual([]);
    expect((await events.find()).map((e) => e.orderReference)).toEqual(['KOM-REAL']);
    expect((await earnings.find()).map((l) => l.orderReference)).toEqual(['KOM-REAL']);
    expect((await shifts.find()).map((x) => x.riderId)).toEqual([realRider.id]);
    expect((await ops.find()).map((x) => x.hubId)).toEqual([realHub.id]); // the demo warehouse's rule and rates went with it; the real warehouse keeps its row
    expect((await ds.getRepository(AuditLog).find()).map((a) => a.detail)).toEqual(['real']);
  });

  it('removes the vehicle, documents (with their private file), proofs of delivery (with both files under pod/), order requests and payout audit lines of the demo, and keeps a real rider\'s and a real customer\'s', async () => {
    const w = await world();
    const demoRider = await user('rider@demo.komoriko.test', 'rider', 'Demo Rider');
    const realRider = await user('rider2@company.com', 'rider', 'Real Rider');
    const realHub = await ds.getRepository(Hub).save(ds.getRepository(Hub).create({ name: 'Entrepôt Kinshasa', city: 'Kinshasa' }));
    const tasks = ds.getRepository(DeliveryTask);
    const demoTask = await tasks.save(tasks.create({ orderId: w.dOrder.id, orderReference: 'KOM-DEMO', kind: 'delivery', status: 'delivered', riderId: demoRider.id, hubId: realHub.id }));
    const realTask = await tasks.save(tasks.create({ orderId: w.realOrder.id, orderReference: 'KOM-REAL', kind: 'delivery', status: 'delivered', riderId: realRider.id, hubId: realHub.id }));
    // vehicles and documents
    const vehicles = ds.getRepository(RiderVehicle);
    const demoVehicle = await vehicles.save(vehicles.create({ riderId: demoRider.id, type: 'motorbike' }));
    await vehicles.save(vehicles.create({ riderId: realRider.id, type: 'car' }));
    const files = ds.getRepository(PrivateFile);
    const mkFile = (owner: string, stored: string) => files.save(files.create({ ownerUserId: owner, kind: 'rider_doc', storedName: stored, mime: 'image/jpeg', size: 1 }));
    writeFileSync(join(dirs.priv, 'demo-doc.jpg'), 'x');
    writeFileSync(join(dirs.priv, 'real-doc.jpg'), 'x');
    const demoFile = await mkFile(demoRider.id, 'demo-doc.jpg');
    const realFile = await mkFile(realRider.id, 'real-doc.jpg');
    const docs = ds.getRepository(RiderDocument);
    const demoDoc = await docs.save(docs.create({ riderId: demoRider.id, type: 'driver_licence', fileId: demoFile.id, mime: 'image/jpeg', size: 1, status: 'approved' }));
    await docs.save(docs.create({ riderId: realRider.id, type: 'driver_licence', fileId: realFile.id, mime: 'image/jpeg', size: 1, status: 'approved' }));
    // proofs and their files
    mkdirSync(join(dirs.priv, 'pod'));
    for (const f of ['demo-photo.jpg', 'demo-sign.png', 'real-photo.jpg', 'real-sign.png']) writeFileSync(join(dirs.priv, 'pod', f), 'x');
    const proofs = ds.getRepository(DeliveryProof);
    await proofs.save(proofs.create({ taskId: demoTask.id, orderId: w.dOrder.id, riderId: demoRider.id, photoFile: 'demo-photo.jpg', photoMime: 'image/jpeg', signatureFile: 'demo-sign.png', signatureMime: 'image/png' }));
    await proofs.save(proofs.create({ taskId: realTask.id, orderId: w.realOrder.id, riderId: realRider.id, photoFile: 'real-photo.jpg', photoMime: 'image/jpeg', signatureFile: 'real-sign.png', signatureMime: 'image/png' }));
    // order requests
    const requests = ds.getRepository(OrderRequest);
    await requests.save(requests.create({ customerId: w.dCust.id, requestKey: 'k1', orderId: w.dOrder.id, startedAt: new Date(), finishedAt: new Date(), outcome: 'placed' }));
    await requests.save(requests.create({ customerId: w.realCustomer.id, requestKey: 'k1', orderId: w.realOrder.id, startedAt: new Date(), finishedAt: new Date(), outcome: 'placed' }));
    // a payout and its audit line (the actor is the system, not a demo name), a vehicle audit line, and a real one
    const payouts = ds.getRepository(RiderPayout);
    const payout = await payouts.save(payouts.create({ riderId: demoRider.id, reference: 'RP-1', amountUsd: 1, lineIds: '[]', lineCount: 0, phone: '+243900000131', provider: 'AFRICELL_COD', status: 'failed', failureReason: 'x', createdBy: 'f' }));
    const audit = ds.getRepository(AuditLog);
    const line = (action: string, entityId: string, detail: string) => audit.save(audit.create({ actor: 'pawaPay', role: 'system', action, entity: 'rider_payout', entityId, detail }));
    await line('rider.pay.failed', payout.id, 'demo payout');
    await line('rider.vehicle.updated', demoVehicle.id, 'demo vehicle');
    await line('rider.document.approved', demoDoc.id, 'demo doc');
    await line('rider.pay.failed', 'real-payout', 'real');

    const plan = await planRemoval(ds);
    const counted = Object.fromEntries(plan.counts);
    expect([counted['rider_vehicles'], counted['rider_documents'], counted['delivery_proofs'], counted['order_requests']]).toEqual([1, 1, 1, 1]);
    expect(plan.files.proofs.sort()).toEqual(['demo-photo.jpg', 'demo-sign.png']);
    const dry = await removeDemo(ds, { yes: false, uploadDir: dirs.up, privateDir: dirs.priv });
    expect(dry.deleted).toEqual([]);
    expect(existsSync(join(dirs.priv, 'pod', 'demo-photo.jpg'))).toBe(true);

    const res = await removeDemo(ds, { yes: true, uploadDir: dirs.up, privateDir: dirs.priv });
    expect(res.blockers).toEqual([]);
    expect((await vehicles.find()).map((v) => v.riderId)).toEqual([realRider.id]);
    expect((await docs.find()).map((d) => d.riderId)).toEqual([realRider.id]);
    expect((await proofs.find()).map((p) => p.riderId)).toEqual([realRider.id]);
    expect((await requests.find()).map((r) => r.customerId)).toEqual([w.realCustomer.id]);
    expect(existsSync(join(dirs.priv, 'pod', 'demo-photo.jpg'))).toBe(false);
    expect(existsSync(join(dirs.priv, 'pod', 'demo-sign.png'))).toBe(false);
    expect(existsSync(join(dirs.priv, 'pod', 'real-photo.jpg'))).toBe(true);
    expect(existsSync(join(dirs.priv, 'pod', 'real-sign.png'))).toBe(true);
    expect(existsSync(join(dirs.priv, 'demo-doc.jpg'))).toBe(false);
    expect(existsSync(join(dirs.priv, 'real-doc.jpg'))).toBe(true);
    expect((await files.find()).map((f) => f.storedName)).toEqual(['real-doc.jpg']);
    expect(res.filesRemoved.private).toBe(3); // the document scan and the two proof files
    expect((await audit.find()).map((a) => a.detail)).toEqual(['real']);
  });

  it('refuses while a real delivery uses the demo warehouse', async () => {
    await world();
    const hub = await ds
      .getRepository(Hub)
      .findOneOrFail({ where: { name: DEMO_HUB_NAME } });
    await ds.getRepository(DeliveryTask).save(
      ds.getRepository(DeliveryTask).create({
        orderId: 'real-order',
        orderReference: 'KOM-REAL',
        kind: 'delivery',
        status: 'unassigned',
        hubId: hub.id,
      }),
    );
    const plan = await planRemoval(ds);
    expect(plan.blockers.join(' ')).toMatch(/demo warehouse/);
  });

  describe('split orders', () => {
    /** A demo customer's two-seller order, delivered on two legs (each leg with its sellers), and its payment. */
    async function splitWorld() {
      const w = await world();
      const order = await ds.getRepository(Order).findOneOrFail({
        where: { id: w.dOrder.id },
      });
      const at = new Date();
      await ds
        .getRepository(OrderItem)
        .update({ orderId: order.id }, { deliveredAt: at });
      for (const [i, sellerIds] of [
        [1, ['s-a']],
        [2, ['s-b']],
      ] as const)
        await ds.getRepository(DeliveryTask).save(
          ds.getRepository(DeliveryTask).create({
            orderId: order.id,
            orderReference: order.reference,
            kind: 'delivery',
            status: 'delivered',
            sellerIds: [...sellerIds],
            deliveredAt: at,
          }),
        );
      await ds.getRepository(Payment).save(
        ds.getRepository(Payment).create({
          reference: 'PAY-SPLIT-1',
          orderId: order.id,
          orderReference: order.reference,
          userId: order.customerId,
          method: 'wallet',
          amountUsd: 7.5,
          status: 'succeeded',
        }),
      );
      // A sign-in of a demo account (a tester used the demo) leaves a session behind.
      await ds.getRepository(RefreshToken).save(
        ds.getRepository(RefreshToken).create({
          id: 'rt-demo-1',
          userId: w.dCust.id,
          familyId: 'f1',
          expiresAt: new Date(Date.now() + 86_400_000),
        } as never),
      );
      return w;
    }

    it('removes the parcel labels and their scans of the demo orders and returns, and keeps a real order\'s', async () => {
      const w = await splitWorld();
      const tasks = await ds.getRepository(DeliveryTask).find();
      const demoParcel = await ds.getRepository(Parcel).save(ds.getRepository(Parcel).create({ code: 'PKG-DEMOAAAA', orderId: w.dOrder.id, sellerId: 's-a', boxNo: 1, boxCount: 2 }));
      const demoReturn = await ds.getRepository(Parcel).save(ds.getRepository(Parcel).create({ code: 'PKG-DEMOBBBB', orderId: w.dOrder.id, sellerId: null, returnId: 'dispute-none', boxNo: 1, boxCount: 1 }));
      const realParcel = await ds.getRepository(Parcel).save(ds.getRepository(Parcel).create({ code: 'PKG-REALAAAA', orderId: 'real-order', sellerId: 's-z', boxNo: 1, boxCount: 1 }));
      for (const stage of ['pickup', 'dropoff'] as const)
        await ds.getRepository(ParcelScan).save(ds.getRepository(ParcelScan).create({ parcelId: demoParcel.id, taskId: tasks[0].id, stage, actorId: null, actorRole: 'rider', at: new Date(), manual: false }));
      await ds.getRepository(ParcelScan).save(ds.getRepository(ParcelScan).create({ parcelId: realParcel.id, taskId: 'real-task', stage: 'pickup', actorId: null, actorRole: 'rider', at: new Date(), manual: false }));
      const plan = await planRemoval(ds);
      expect(plan.counts.find(([t]) => t === 'parcels')?.[1]).toBe(2);
      expect(plan.counts.find(([t]) => t === 'parcel_scans')?.[1]).toBe(2);
      const res = await removeDemo(ds, { yes: true, uploadDir: dirs.up, privateDir: dirs.priv });
      expect(res.blockers).toEqual([]);
      expect((await ds.getRepository(Parcel).find()).map((p) => p.code)).toEqual(['PKG-REALAAAA']);
      expect(await ds.getRepository(ParcelScan).count()).toBe(1);
      expect(demoReturn.returnId).toBe('dispute-none');
    });

    it('removes the legs, the lines and the payment', async () => {
      await splitWorld();
      const plan = await planRemoval(ds);
      expect(plan.counts.find(([t]) => t === 'delivery_tasks')?.[1]).toBe(2);
      expect(plan.counts.find(([t]) => t === 'payments')?.[1]).toBe(1);
      const res = await removeDemo(ds, {
        yes: true,
        uploadDir: dirs.up,
        privateDir: dirs.priv,
      });
      expect(res.blockers).toEqual([]);
      expect(await ds.getRepository(DeliveryTask).count()).toBe(0);
      expect(await ds.getRepository(Payment).count()).toBe(0);
      expect(await ds.getRepository(RefreshToken).count()).toBe(0);
      expect(await ds.getRepository(Order).count()).toBe(1); // the real one
      // Nothing left to remove: a second run finds no demo data and prints no note.
      expect((await planRemoval(ds)).notes).toEqual([]);
    });
  });

  it('also removes an account still on the legacy demo domain (seeded before the rename to KOMORIKO)', async () => {
    await user('boss@company.com', 'admin', 'Boss');
    const old = await user(
      'customer.full@demo.sombateka.test',
      'customer',
      'Old Demo Customer',
    );
    await ds.getRepository(WalletTransaction).save(
      ds.getRepository(WalletTransaction).create({
        userId: old.id,
        type: 'topup',
        amount: 5,
        balance: 5,
        description: 'demo',
      }),
    );
    const plan = await planRemoval(ds);
    expect(plan.userIds).toEqual([old.id]);
    const res = await removeDemo(ds, {
      yes: true,
      uploadDir: dirs.up,
      privateDir: dirs.priv,
    });
    expect(res.blockers).toEqual([]);
    expect(await ds.getRepository(User).count()).toBe(1); // only the real admin is left
    expect(await ds.getRepository(WalletTransaction).count()).toBe(0);
  });

  it('says there is nothing to do on a database without demo data', async () => {
    await user('boss@company.com', 'admin', 'Boss');
    const res = await removeDemo(ds, {
      yes: true,
      uploadDir: dirs.up,
      privateDir: dirs.priv,
    });
    expect(res.counts).toEqual([]);
    expect(await ds.getRepository(User).count()).toBe(1);
  });

  describe('real data that points at the demo', () => {
    it('refuses, and deletes nothing, when a real order has a delivery assigned to a demo rider', async () => {
      const w = await world();
      const rider = await user(
        'rider@demo.komoriko.test',
        'rider',
        'Demo Rider',
      );
      const task = await ds.getRepository(DeliveryTask).save(
        ds.getRepository(DeliveryTask).create({
          orderId: w.realOrder.id,
          orderReference: 'KOM-REAL',
          kind: 'delivery',
          status: 'assigned',
          riderId: rider.id,
        }),
      );
      const res = await removeDemo(ds, {
        yes: true,
        uploadDir: dirs.up,
        privateDir: dirs.priv,
      });
      expect(res.blockers.join(' ')).toMatch(/KOM-REAL/);
      expect(res.deleted).toEqual([]);
      expect(
        await ds.getRepository(DeliveryTask).count({ where: { id: task.id } }),
      ).toBe(1);
    });

    it('refuses when a batch of a demo rider holds a parcel of a real order', async () => {
      const w = await world();
      const rider = await user(
        'rider@demo.komoriko.test',
        'rider',
        'Demo Rider',
      );
      const realTask = await ds.getRepository(DeliveryTask).save(
        ds.getRepository(DeliveryTask).create({
          orderId: w.realOrder.id,
          orderReference: 'KOM-REAL',
          kind: 'delivery',
          status: 'unassigned',
        }),
      );
      await ds.getRepository(WarehouseBatch).save(
        ds.getRepository(WarehouseBatch).create({
          reference: 'B-1',
          riderId: rider.id,
          taskIds: JSON.stringify([realTask.id]),
        }),
      );
      const res = await removeDemo(ds, {
        yes: true,
        uploadDir: dirs.up,
        privateDir: dirs.priv,
      });
      expect(res.blockers.join(' ')).toMatch(/batch/);
      expect(await ds.getRepository(WarehouseBatch).count()).toBe(1);
    });

    it('removes a batch of a demo rider that holds only demo parcels', async () => {
      const w = await world();
      const rider = await user(
        'rider@demo.komoriko.test',
        'rider',
        'Demo Rider',
      );
      const demoTask = await ds.getRepository(DeliveryTask).save(
        ds.getRepository(DeliveryTask).create({
          orderId: w.dOrder.id,
          orderReference: 'KOM-DEMO',
          kind: 'delivery',
          status: 'unassigned',
        }),
      );
      await ds.getRepository(WarehouseBatch).save(
        ds.getRepository(WarehouseBatch).create({
          reference: 'B-2',
          riderId: rider.id,
          taskIds: JSON.stringify([demoTask.id]),
        }),
      );
      const res = await removeDemo(ds, {
        yes: true,
        uploadDir: dirs.up,
        privateDir: dirs.priv,
      });
      expect(res.blockers).toEqual([]);
      expect(await ds.getRepository(WarehouseBatch).count()).toBe(0);
    });

    it('refuses while a real staff member belongs to the demo warehouse, and while a real order is routed to it', async () => {
      const w = await world();
      const hub = await ds
        .getRepository(Hub)
        .findOneOrFail({ where: { name: DEMO_HUB_NAME } });
      await ds.getRepository(User).save(
        ds.getRepository(User).create({
          email: 'ops@company.com',
          emailHash: 'h-ops',
          passwordHash: 'x',
          name: 'Real Rider',
          role: 'rider',
          hubId: hub.id,
        }),
      );
      await ds
        .getRepository(Order)
        .update({ id: w.realOrder.id }, { destinationHubId: hub.id });
      const res = await removeDemo(ds, {
        yes: true,
        uploadDir: dirs.up,
        privateDir: dirs.priv,
      });
      expect(res.blockers.join(' ')).toMatch(/real staff member/);
      expect(res.blockers.join(' ')).toMatch(/routed to the demo warehouse/);
      expect(res.deleted).toEqual([]);
    });

    it('clears the origin warehouse of a real store that pointed at the demo warehouse', async () => {
      await world();
      const hub = await ds
        .getRepository(Hub)
        .findOneOrFail({ where: { name: DEMO_HUB_NAME } });
      await ds
        .getRepository(Seller)
        .update({ name: 'Real Store' }, { originHubId: hub.id });
      const res = await removeDemo(ds, {
        yes: true,
        uploadDir: dirs.up,
        privateDir: dirs.priv,
      });
      expect(res.sellersReset).toBe(1);
      expect(
        (
          await ds
            .getRepository(Seller)
            .findOneOrFail({ where: { name: 'Real Store' } })
        ).originHubId,
      ).toBeNull();
    });
  });

  describe('lines matched by name', () => {
    const audit = (actor: string) =>
      ds.getRepository(AuditLog).save(
        ds.getRepository(AuditLog).create({
          actor,
          role: 'admin',
          action: 'x',
          entity: 'e',
          entityId: null,
          detail: null,
        }),
      );

    it('removes audit lines written under a demo name', async () => {
      await world();
      await audit('Demo Customer');
      await removeDemo(ds, {
        yes: true,
        uploadDir: dirs.up,
        privateDir: dirs.priv,
      });
      expect(await ds.getRepository(AuditLog).count()).toBe(0);
    });

    it('keeps the audit lines of a real person who has the same name as a demo account', async () => {
      await world();
      await user('namesake@gmail.com', 'admin', 'Demo Customer');
      await audit('Demo Customer');
      await audit('Demo seed');
      await removeDemo(ds, {
        yes: true,
        uploadDir: dirs.up,
        privateDir: dirs.priv,
      });
      const left = await ds.getRepository(AuditLog).find();
      expect(left.map((l) => l.actor)).toEqual(['Demo Customer']);
    });
  });
});

/** Demo phone numbers cannot be told apart from real ones by the SMS provider: seeding must never send a message. */
describe('demo seed sends no message', () => {
  it('does not use the messaging or verification services', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readdirSync, readFileSync } = require('fs') as typeof import('fs');
    const dir = __dirname;
    const files = [
      ...readdirSync(dir)
        .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
        .map((f) => join(dir, f)),
      join(dir, '..', 'seed-demo.ts'),
      join(dir, '..', 'seed-demo-remove.ts'),
    ];
    for (const f of files)
      expect(readFileSync(f, 'utf8')).not.toMatch(
        /messaging\.service|VerificationService|sendSms|sendEmail|MessagingService/,
      );
  });
});
