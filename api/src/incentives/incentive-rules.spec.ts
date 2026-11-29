import { amountOf, cents, countParcels, creditsOf, dayOf, effectiveRate, periodOf, rateUsd } from './incentive-rules';

const ev = (type: string, kind: string, extra: Record<string, unknown> = {}) => ({ type, kind, riderId: 'r1', meta: null, ...extra });

describe('incentive rules: what a trace event earns', () => {
  it('a pickup earns on the warehouse scan-in, a return pickup the same', () => {
    expect(creditsOf(ev('scanned_in', 'pickup'))).toEqual(['pickup']);
    expect(creditsOf(ev('scanned_in', 'return_pickup'))).toEqual(['pickup']);
  });

  it('the rider picking the parcel up earns nothing yet (a fake pickup would otherwise pay)', () => {
    for (const type of ['assigned', 'unassigned', 'picked_up', 'in_transit']) expect(creditsOf(ev(type, 'pickup'))).toEqual([]);
  });

  it('a delivery earns at the confirmed handover; return to seller and replacement are handovers too', () => {
    for (const kind of ['delivery', 'return_to_seller', 'replacement_delivery']) expect(creditsOf(ev('delivered', kind))).toEqual(['delivery']);
  });

  it('an express leg earns BOTH a pickup and a delivery at the handover', () => {
    expect(creditsOf(ev('delivered', 'express'))).toEqual(['pickup', 'delivery']);
  });

  it('transfers earn nothing, whatever happens to them', () => {
    for (const kind of ['transfer', 'return_transfer']) for (const type of ['scanned_in', 'delivered', 'picked_up']) expect(creditsOf(ev(type, kind))).toEqual([]);
  });

  it('a failed attempt, a void and a return to seller send-back earn nothing', () => {
    for (const type of ['failed', 'voided', 'returned']) for (const kind of ['delivery', 'pickup', 'express']) expect(creditsOf(ev(type, kind))).toEqual([]);
  });

  it('a leg of the wrong shape earns nothing: a delivery scanned in, a pickup "delivered"', () => {
    expect(creditsOf(ev('scanned_in', 'delivery'))).toEqual([]);
    expect(creditsOf(ev('delivered', 'pickup'))).toEqual([]);
  });

  it('rows rebuilt from old task times, legs closed by hand and rows with nobody never earn', () => {
    expect(creditsOf(ev('delivered', 'delivery', { meta: { backfilled: true } }))).toEqual([]);
    expect(creditsOf(ev('scanned_in', 'pickup', { meta: { backfilled: true, approximate: true } }))).toEqual([]);
    expect(creditsOf(ev('delivered', 'delivery', { meta: { manual: true } }))).toEqual([]);
    expect(creditsOf(ev('delivered', 'delivery', { riderId: null }))).toEqual([]);
    expect(creditsOf(ev('delivered', 'delivery', { meta: { sharedBy: 2 } }))).toEqual(['delivery']); // shared boxes are a counting matter, not a refusal
  });
});

describe('incentive rules: money', () => {
  it('rounds the amount once, to cents', () => {
    expect(amountOf(3, 0.25)).toBe(0.75);
    expect(amountOf(3, 0.1)).toBe(0.3);
    expect(amountOf(7, 0.35)).toBe(2.45);
    expect(cents(1.005)).toBe(1.01);
  });

  it('the warehouse rate wins when it is set, even at zero; null falls back to the platform rate', () => {
    expect(effectiveRate(0.5, 0.25)).toBe(0.5);
    expect(effectiveRate(0, 0.25)).toBe(0);
    expect(effectiveRate(null, 0.25)).toBe(0.25);
    expect(effectiveRate(undefined, 0.25)).toBe(0.25);
  });

  it('a rate is 0 to 100 with at most two decimals', () => {
    expect(rateUsd('0.25', 'Pickup rate')).toBe(0.25);
    expect(rateUsd(0, 'Pickup rate')).toBe(0);
    expect(rateUsd(100, 'Pickup rate')).toBe(100);
    expect(() => rateUsd(-1, 'Pickup rate')).toThrow(/Pickup rate must be/);
    expect(() => rateUsd(100.01, 'Pickup rate')).toThrow(/Pickup rate must be/);
    expect(() => rateUsd('abc', 'Pickup rate')).toThrow(/Pickup rate must be/);
    expect(() => rateUsd(0.255, 'Delivery rate')).toThrow('Delivery rate must have at most two decimals.');
  });
});

describe('incentive rules: pay periods', () => {
  it('a week runs from Monday 00:00 in the warehouse zone to the next Monday', () => {
    // Wednesday 2026-11-25 10:00 UTC; Kinshasa is UTC+1 all year.
    const p = periodOf(new Date('2026-11-25T10:00:00Z'), 'Africa/Kinshasa');
    expect(p.start.toISOString()).toBe('2026-11-22T23:00:00.000Z'); // Monday 23 Nov 00:00 local
    expect(p.end.toISOString()).toBe('2026-11-29T23:00:00.000Z');
  });

  it('the last minute of Sunday local is still the old week; Monday 00:00 local starts the next', () => {
    const sundayLate = periodOf(new Date('2026-11-29T22:59:00Z'), 'Africa/Kinshasa'); // Sunday 23:59 local
    const mondayFirst = periodOf(new Date('2026-11-29T23:00:00Z'), 'Africa/Kinshasa'); // Monday 00:00 local
    expect(sundayLate.start.toISOString()).toBe('2026-11-22T23:00:00.000Z');
    expect(mondayFirst.start.toISOString()).toBe('2026-11-29T23:00:00.000Z');
    expect(mondayFirst.start.getTime()).toBe(sundayLate.end.getTime());
  });

  it('with no zone the week is UTC; a bad zone falls back to UTC', () => {
    expect(periodOf(new Date('2026-11-25T10:00:00Z')).start.toISOString()).toBe('2026-11-23T00:00:00.000Z');
    expect(periodOf(new Date('2026-11-25T10:00:00Z'), null).end.toISOString()).toBe('2026-11-30T00:00:00.000Z');
    expect(periodOf(new Date('2026-11-25T10:00:00Z'), 'Not/AZone').start.toISOString()).toBe('2026-11-23T00:00:00.000Z');
  });

  it('works across a clock change (America/New_York, 1 Nov 2026) and east of UTC', () => {
    const ny = periodOf(new Date('2026-11-04T12:00:00Z'), 'America/New_York'); // week of Mon 2 Nov, after the clock went back on Sun 1 Nov
    expect(ny.start.toISOString()).toBe('2026-11-02T05:00:00.000Z');
    expect(ny.end.toISOString()).toBe('2026-11-09T05:00:00.000Z');
    const across = periodOf(new Date('2026-10-28T12:00:00Z'), 'America/New_York'); // week of Mon 26 Oct (EDT) ends Mon 2 Nov 00:00 (EST)
    expect(across.start.toISOString()).toBe('2026-10-26T04:00:00.000Z');
    expect(across.end.toISOString()).toBe('2026-11-02T05:00:00.000Z');
    const east = periodOf(new Date('2026-11-24T20:00:00Z'), 'Africa/Lubumbashi'); // UTC+2
    expect(east.start.toISOString()).toBe('2026-11-22T22:00:00.000Z');
  });

  it('"today" is the local calendar day', () => {
    const d = dayOf(new Date('2026-11-25T23:30:00Z'), 'Africa/Kinshasa'); // already Thursday 00:30 local
    expect(d.start.toISOString()).toBe('2026-11-25T23:00:00.000Z');
    expect(d.end.toISOString()).toBe('2026-11-26T23:00:00.000Z');
  });
});

describe('incentive rules: counting parcels', () => {
  const row = (type: string, kind: string, codes: string[] | null, extra: Record<string, unknown> = {}) => ({ ...ev(type, kind, extra), parcelIds: codes ? JSON.stringify(codes) : null });

  it('counts boxes handed over and brought in, an express handover on both sides', () => {
    expect(
      countParcels([row('scanned_in', 'pickup', ['A', 'B']), row('delivered', 'delivery', ['A', 'B']), row('delivered', 'express', ['C'])]),
    ).toEqual({ pickups: 3, deliveries: 3 });
  });

  it('counts the same box once per leg kind: sibling orders of one label set repeat the codes', () => {
    expect(countParcels([row('delivered', 'delivery', ['A', 'B']), row('delivered', 'delivery', ['A', 'B']), row('delivered', 'delivery', ['A', 'B'])])).toEqual({ pickups: 0, deliveries: 2 });
  });

  it('a leg with no label counts one parcel each; transfers, failures and rebuilt rows count nothing', () => {
    expect(countParcels([row('delivered', 'delivery', null), row('delivered', 'delivery', null)])).toEqual({ pickups: 0, deliveries: 2 });
    expect(countParcels([row('scanned_in', 'transfer', ['A']), row('failed', 'delivery', ['A']), row('delivered', 'delivery', ['Z'], { meta: { backfilled: true } })])).toEqual({ pickups: 0, deliveries: 0 });
  });
});
