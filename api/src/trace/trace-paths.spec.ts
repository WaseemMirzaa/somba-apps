import { DataSource } from 'typeorm';
import { DeliveryTask, DeliveryTaskEvent, Order, OrderItem, Parcel, ParcelGroupOrder, Payment, User } from '../database/entities';
import { OrdersService } from '../orders/orders.service';
import { PaymentsService } from '../payments/payments.service';
import { recordingEmitter, testDb } from '../testing/test-db';
import { WalletService } from '../wallet/wallet.service';
import { TraceService, finishedType } from './trace.service';

/** The two paths outside logistics that close a delivery task: a refund voids the open legs, an operator marks the order delivered by hand. */
describe('trace: refunds and hand-delivered orders', () => {
  let ds: DataSource;
  let trace: TraceService;
  let order: Order;
  let rider: User;
  const rows = (taskId: string) => ds.getRepository(DeliveryTaskEvent).find({ where: { taskId }, order: { at: 'ASC', id: 'ASC' } });
  const mkTask = (kind: DeliveryTask['kind'], status: DeliveryTask['status'], riderId: string | null) =>
    ds.getRepository(DeliveryTask).save(ds.getRepository(DeliveryTask).create({ orderId: order.id, orderReference: order.reference, kind, status, riderId, hubId: 'hub-1' }));

  beforeEach(async () => {
    ds = await testDb();
    trace = new TraceService(ds.getRepository(DeliveryTaskEvent), ds.getRepository(DeliveryTask), ds.getRepository(User), ds.getRepository(Parcel), ds.getRepository(ParcelGroupOrder));
    rider = await ds.getRepository(User).save(ds.getRepository(User).create({ emailHash: 'r', email: 'r@t.test', passwordHash: 'x', name: 'Rider', role: 'rider' }));
    order = await ds.getRepository(Order).save(
      ds.getRepository(Order).create({ reference: 'KOM-1', customerId: 'c1', customerName: 'C', status: 'out_for_delivery', paymentMethod: 'stripe_card', totalUsd: 20, shippingAddress: '{}', items: [Object.assign(new OrderItem(), { productId: 'p1', productName: 'X', variant: 'Default', qty: 1, priceUsd: 20, fulfilment: 'received' })] }),
    );
  });
  afterEach(async () => ds.destroy());

  it('a refunded order voids every open leg with one `voided` row each ("Refunded")', async () => {
    const emitter = recordingEmitter();
    const wallet = new WalletService(ds.getRepository(User), ds.getRepository('WalletTransaction') as never, emitter as never);
    const payments = new PaymentsService(
      ds.getRepository(Payment), ds.getRepository(Order), wallet, { toUser: async () => undefined } as never, emitter as never, {} as never,
      { name: 'sandbox' } as never, ds.getRepository(DeliveryTask), { restock: async () => undefined } as never, null, null, trace,
    );
    const a = await mkTask('pickup', 'assigned', rider.id);
    const b = await mkTask('delivery', 'unassigned', null);
    const done = await mkTask('pickup', 'delivered', rider.id);
    await (payments as unknown as { closeRefundedOrder(o: Order): Promise<void> }).closeRefundedOrder(order);
    expect((await rows(a.id)).map((r) => [r.type, r.riderId, r.reason])).toEqual([['voided', rider.id, 'Refunded']]);
    expect((await rows(b.id)).map((r) => [r.type, r.riderId, r.reason])).toEqual([['voided', null, 'Refunded']]);
    expect(await rows(done.id)).toEqual([]);
  });

  it('an operator marking the order delivered closes the open legs: `delivered` for a customer leg, `scanned_in` for one that ends at a warehouse, flagged as by hand', async () => {
    const emitter = { ...recordingEmitter(), registerFanout: () => undefined, registerUserView: () => undefined };
    const noop = { registerFanout: () => undefined, registerUserView: () => undefined, registerOrderSettledHandler: () => undefined, registerFailedHandler: () => undefined };
    const a = await mkTask('delivery', 'in_transit', rider.id);
    const b = await mkTask('pickup', 'picked_up', rider.id);
    const orders = new OrdersService(
      ds.getRepository(Order), ds.getRepository(DeliveryTask), {} as never, noop as never, {} as never, { toUser: async () => undefined } as never, emitter as never, noop as never, {} as never, {} as never, {} as never,
      undefined, undefined, undefined, { emitTask: async () => undefined } as never, undefined, undefined, undefined, trace,
    );
    await orders.updateStatus(order.id, 'delivered', { id: 'op-1', name: 'Op', role: 'admin_operations' });
    const ra = await rows(a.id);
    const rb = await rows(b.id);
    expect(ra.map((r) => [r.type, r.actorId, r.actorRole, r.riderId])).toEqual([['delivered', 'op-1', 'admin_operations', rider.id]]);
    expect(rb.map((r) => r.type)).toEqual(['scanned_in']);
    expect(JSON.parse(ra[0].meta as string)).toMatchObject({ manual: true });
  });

  it('finishedType: a leg that ends at a warehouse is scanned in, one that ends with the rider is delivered', () => {
    expect(['pickup', 'transfer', 'return_pickup', 'return_transfer'].map((k) => finishedType(k as never))).toEqual(['scanned_in', 'scanned_in', 'scanned_in', 'scanned_in']);
    expect(['delivery', 'express', 'return_to_seller', 'replacement_delivery'].map((k) => finishedType(k as never))).toEqual(['delivered', 'delivered', 'delivered', 'delivered']);
  });
});
