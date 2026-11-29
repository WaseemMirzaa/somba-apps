import { DataSource } from 'typeorm';
import { DeliveryTask, DeliveryTaskEvent, ENTITIES, Parcel, User } from '../database/entities';
import { TraceService } from '../trace/trace.service';
import { LogisticsService } from './logistics.service';

/**
 * `LogisticsService.reverseDelivered`: the delivery itself was reversed (a "not received" dispute decided for the customer). One
 * `voided` ledger row marked `meta.reversal` per DELIVERED customer leg, once; nothing for open legs, other kinds or other orders.
 */
describe('LogisticsService.reverseDelivered', () => {
  let ds: DataSource;
  let trace: TraceService;
  let fake: { trace: TraceService; tasks: unknown };
  const rows: DeliveryTaskEvent[] = [];
  const reverse = (orderId: string, actor?: { id: string; role: string } | null) => LogisticsService.prototype.reverseDelivered.call(fake, orderId, 'Delivery not received (dispute DSP-1)', actor);
  let seq = 0;
  const task = (o: Partial<DeliveryTask> = {}) =>
    ds.getRepository(DeliveryTask).save(
      ds.getRepository(DeliveryTask).create({ orderId: 'order-1', orderReference: 'KOM-1', kind: 'delivery', status: 'delivered', riderId: 'rider-1', hubId: 'hub-1', code: `${++seq}`, ...o } as Partial<DeliveryTask>),
    );

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: ENTITIES, synchronize: true });
    await ds.initialize();
    trace = new TraceService(ds.getRepository(DeliveryTaskEvent), ds.getRepository(DeliveryTask), ds.getRepository(User), ds.getRepository(Parcel), ds.getRepository('ParcelGroupOrder') as never);
    rows.length = 0;
    trace.onRecorded((r) => void rows.push(r));
    fake = { trace, tasks: ds.getRepository(DeliveryTask) };
  });
  afterEach(async () => ds.destroy());

  it('writes one reversal row per delivered customer leg (delivery and express), about the rider who delivered, with the actor and the reason', async () => {
    const d = await task({ kind: 'delivery' });
    const x = await task({ kind: 'express', riderId: 'rider-2' });
    expect(await reverse('order-1', { id: 'a0', role: 'admin' })).toBe(2);
    expect(rows.map((r) => [r.taskId, r.type, r.riderId, r.actorId, r.actorRole, r.reason])).toEqual(
      expect.arrayContaining([
        [d.id, 'voided', 'rider-1', 'a0', 'admin', 'Delivery not received (dispute DSP-1)'],
        [x.id, 'voided', 'rider-2', 'a0', 'admin', 'Delivery not received (dispute DSP-1)'],
      ]),
    );
    expect(rows.every((r) => JSON.parse(r.meta as string).reversal === true)).toBe(true);
    // the leg itself is untouched: the rider did go there
    expect((await ds.getRepository(DeliveryTask).findOneByOrFail({ id: d.id })).status).toBe('delivered');
  });

  it('is idempotent: a replayed decision writes nothing more', async () => {
    await task();
    expect(await reverse('order-1')).toBe(1);
    expect(await reverse('order-1')).toBe(0);
    expect(rows).toHaveLength(1);
  });

  it('leaves alone open legs, failed legs, warehouse legs, return and replacement legs, and other orders', async () => {
    await task({ status: 'in_transit' });
    await task({ status: 'failed' });
    await task({ kind: 'pickup' });
    await task({ kind: 'transfer' });
    await task({ kind: 'return_to_seller' });
    await task({ kind: 'replacement_delivery', replacementId: 'rep-1' });
    await task({ kind: 'delivery', disputeId: 'dsp-9' });
    await task({ orderId: 'order-2', orderReference: 'KOM-2' });
    expect(await reverse('order-1')).toBe(0);
    expect(rows).toHaveLength(0);
  });

  it('does nothing (and does not throw) when there is no ledger', async () => {
    await task();
    expect(await LogisticsService.prototype.reverseDelivered.call({ tasks: fake.tasks }, 'order-1', 'x')).toBe(0);
  });
});
