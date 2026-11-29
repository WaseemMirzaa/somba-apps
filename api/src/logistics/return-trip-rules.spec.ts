import {
  customerAddressText,
  DEFAULT_BAG_CAPACITY,
  NearRider,
  NO_VEHICLE_CAPACITY,
  RETURN_TRIP_RADIUS_DEFAULT,
  bagCapacityOf,
  bagLabel,
  bagLoad,
  boxesOfLeg,
  distanceFor,
  isReadyToAssign,
  lastStopOf,
  mergeBagCapacity,
  parseBagCapacity,
  pickNearest,
  radiusOf,
  returnTripNotice,
  returnTripNoticeFr,
  stopOfLeg,
  suggestFor,
  usesNearRider,
} from './return-trip-rules';
import { haversineKm } from '../common/geo/geo';

// Kinshasa-ish: 0.01 degrees of latitude is about 1.11 km.
const SELLER = { lat: -4.3, lng: 15.3 };
const at = (km: number) => ({ lat: SELLER.lat + km / 111.19, lng: SELLER.lng });
const rider = (o: Partial<NearRider> & { id: string }): NearRider => ({ name: o.id, open: 0, load: 0, capacity: 12, onShift: true, position: null, lastStop: null, ...o });

describe('haversine / distanceFor', () => {
  it('measures great-circle distance and takes the nearer of position and last stop', () => {
    expect(haversineKm(SELLER, at(1))).toBeCloseTo(1, 1);
    const d = distanceFor(SELLER, { position: at(2), lastStop: at(0.8) });
    expect(d?.from).toBe('last_stop');
    expect(d?.km).toBeCloseTo(0.8, 1);
    expect(distanceFor(SELLER, { position: at(0.5), lastStop: at(0.8) })?.from).toBe('position');
  });
  it('is null when the point or both rider points are unknown', () => {
    expect(distanceFor(null, { position: at(1), lastStop: null })).toBeNull();
    expect(distanceFor(SELLER, { position: null, lastStop: null })).toBeNull();
    expect(distanceFor({ lat: 99, lng: 0 }, { position: at(1), lastStop: null })).toBeNull();
  });
});

describe('bag capacity', () => {
  it('has the agreed defaults per vehicle and 12 for a rider with no vehicle', () => {
    for (const t of ['bicycle', 'scooter', 'motorbike', 'other'] as const) expect(DEFAULT_BAG_CAPACITY[t]).toBe(12);
    expect(DEFAULT_BAG_CAPACITY.car).toBe(40);
    expect(DEFAULT_BAG_CAPACITY.van).toBe(200);
    expect(DEFAULT_BAG_CAPACITY.truck).toBe(200);
    expect(bagCapacityOf(null, DEFAULT_BAG_CAPACITY)).toBe(NO_VEHICLE_CAPACITY);
    expect(bagCapacityOf('hoverboard', DEFAULT_BAG_CAPACITY)).toBe(12);
    expect(bagCapacityOf('van', DEFAULT_BAG_CAPACITY)).toBe(200);
  });
  it('overlays what a warehouse saved and ignores junk', () => {
    expect(parseBagCapacity(null)).toEqual(DEFAULT_BAG_CAPACITY);
    expect(parseBagCapacity('not json')).toEqual(DEFAULT_BAG_CAPACITY);
    expect(parseBagCapacity(JSON.stringify({ bicycle: 20, car: 0, van: 'x', boat: 5 }))).toEqual({ ...DEFAULT_BAG_CAPACITY, bicycle: 20 });
  });
  it('validates a patch: whole numbers 1..1000, known types only, partial', () => {
    expect(mergeBagCapacity(DEFAULT_BAG_CAPACITY, { bicycle: 8 })).toEqual({ ...DEFAULT_BAG_CAPACITY, bicycle: 8 });
    expect(() => mergeBagCapacity(DEFAULT_BAG_CAPACITY, { bicycle: 0 })).toThrow(/Bag capacity/);
    expect(() => mergeBagCapacity(DEFAULT_BAG_CAPACITY, { bicycle: 1.5 })).toThrow();
    expect(() => mergeBagCapacity(DEFAULT_BAG_CAPACITY, { bicycle: 5000 })).toThrow();
    expect(() => mergeBagCapacity(DEFAULT_BAG_CAPACITY, { boat: 5 })).toThrow(/unknown vehicle type/);
    expect(() => mergeBagCapacity(DEFAULT_BAG_CAPACITY, 'x')).toThrow();
  });
  it('validates the radius 0.5..50 and defaults to 3', () => {
    expect(RETURN_TRIP_RADIUS_DEFAULT).toBe(3);
    expect(radiusOf(0.5)).toBe(0.5);
    expect(radiusOf('50')).toBe(50);
    expect(() => radiusOf(0.4)).toThrow();
    expect(() => radiusOf(51)).toThrow();
    expect(() => radiusOf('abc')).toThrow();
  });
});

describe('what a rider carries', () => {
  it('counts a leg with no label as 1 box and a labelled leg by its labels', () => {
    expect(boxesOfLeg([])).toBe(1);
    expect(boxesOfLeg(['PKG-A', 'PKG-B'])).toBe(2);
  });
  it('counts a shared label once and adds one for each unlabelled leg', () => {
    expect(bagLoad([{ codes: ['A', 'B'] }, { codes: ['A', 'B'] }, { codes: ['C'] }, { codes: [] }, { codes: [] }])).toBe(5);
    expect(bagLoad([])).toBe(0);
    expect(bagLabel(7, 12)).toBe('7/12');
  });
});

describe('readiness and which rule applies', () => {
  const ready = new Date();
  it('express always waits for ready; a seller pickup waits only under near_rider; a return pickup never waits', () => {
    expect(isReadyToAssign({ kind: 'express', readyAt: null }, 'least_busy')).toBe(false);
    expect(isReadyToAssign({ kind: 'express', readyAt: ready }, 'least_busy')).toBe(true);
    expect(isReadyToAssign({ kind: 'pickup', readyAt: null }, 'least_busy')).toBe(true);
    expect(isReadyToAssign({ kind: 'pickup', readyAt: null }, 'near_rider')).toBe(false);
    expect(isReadyToAssign({ kind: 'pickup', readyAt: ready }, 'near_rider')).toBe(true);
    expect(isReadyToAssign({ kind: 'return_pickup', readyAt: null }, 'near_rider')).toBe(true);
    expect(isReadyToAssign({ kind: 'delivery', readyAt: null }, 'near_rider')).toBe(true);
  });
  it('uses near_rider for pickups and return pickups only: express, transfers and deliveries keep least_busy', () => {
    for (const kind of ['pickup', 'return_pickup']) expect(usesNearRider({ kind }, 'near_rider')).toBe(true);
    for (const kind of ['express', 'transfer', 'return_transfer', 'delivery', 'return_to_seller', 'replacement_delivery']) expect(usesNearRider({ kind }, 'near_rider')).toBe(false);
    expect(usesNearRider({ kind: 'pickup' }, 'least_busy')).toBe(false);
  });
});

describe('pickNearest (the rule near_rider)', () => {
  it('picks the nearest rider within the radius', () => {
    const r = pickNearest(SELLER, 2, [rider({ id: 'far', position: at(2.5) }), rider({ id: 'near', position: at(0.7) }), rider({ id: 'mid', position: at(1.5) })], 3);
    expect(r?.rider.id).toBe('near');
    expect(r?.km).toBeCloseTo(0.7, 1);
  });
  it('returns null when nobody is within the radius (the caller falls back to least_busy)', () => {
    expect(pickNearest(SELLER, 1, [rider({ id: 'a', position: at(3.5) })], 3)).toBeNull();
    expect(pickNearest(SELLER, 1, [], 3)).toBeNull();
  });
  it('leaves out riders who are off shift or on a break', () => {
    expect(pickNearest(SELLER, 1, [rider({ id: 'off', onShift: false, position: at(0.1) })], 3)).toBeNull();
    expect(pickNearest(SELLER, 1, [rider({ id: 'off', onShift: false, position: at(0.1) }), rider({ id: 'on', position: at(2) })], 3)?.rider.id).toBe('on');
  });
  it('leaves out riders whose bag has no room for the leg and takes exactly-full as full', () => {
    const full = rider({ id: 'full', load: 12, capacity: 12, position: at(0.1) });
    const fits = rider({ id: 'fits', load: 10, capacity: 12, position: at(2) });
    expect(pickNearest(SELLER, 1, [full, fits], 3)?.rider.id).toBe('fits');
    expect(pickNearest(SELLER, 3, [fits], 3)).toBeNull(); // 10 + 3 > 12
    expect(pickNearest(SELLER, 2, [fits], 3)?.rider.id).toBe('fits'); // 10 + 2 = 12
  });
  it('uses the last stop when the position is stale (null), and the nearer of the two when both are known', () => {
    expect(pickNearest(SELLER, 1, [rider({ id: 'stale', position: null, lastStop: at(1) })], 3)?.from).toBe('last_stop');
    expect(pickNearest(SELLER, 1, [rider({ id: 'both', position: at(2.5), lastStop: at(0.4) })], 3)?.km).toBeCloseTo(0.4, 1);
  });
  it('has no opinion about a rider with neither position nor stop', () => {
    expect(pickNearest(SELLER, 1, [rider({ id: 'unknown' })], 3)).toBeNull();
  });
  it('breaks ties on fewer open legs, then name, so the choice is stable', () => {
    const a = rider({ id: 'a', name: 'Bea', open: 2, position: at(1) });
    const b = rider({ id: 'b', name: 'Abe', open: 2, position: at(1) });
    const c = rider({ id: 'c', name: 'Zed', open: 0, position: at(1) });
    expect(pickNearest(SELLER, 1, [a, b, c], 3)?.rider.id).toBe('c');
    expect(pickNearest(SELLER, 1, [a, b], 3)?.rider.id).toBe('b');
  });
});

describe('suggestFor', () => {
  const pk = (id: string, km: number, boxes = 1) => ({ id, point: at(km), boxes, readyAt: new Date(2026, 0, 1, 10, Number(id.replace(/\D/g, '')) || 0) });
  it('lists pickups within the radius nearest first, and nothing for a rider off shift', () => {
    const r = rider({ id: 'r', position: SELLER });
    expect(suggestFor(r, [pk('p1', 2.5), pk('p2', 0.5), pk('p3', 3.5)], 3).map((x) => x.pickup.id)).toEqual(['p2', 'p1']);
    expect(suggestFor({ ...r, onShift: false }, [pk('p1', 1)], 3)).toEqual([]);
  });
  it('stops offering when the bag would overflow, counting what was already offered', () => {
    const r = rider({ id: 'r', position: SELLER, load: 4, capacity: 12 });
    expect(suggestFor(r, [pk('p1', 0.5, 5), pk('p2', 1, 5), pk('p3', 1.5, 2)], 3).map((x) => x.pickup.id)).toEqual(['p1', 'p3']); // 4+5=9, +5>12 skip, +2=11
  });
  it('honours the limit', () => {
    const r = rider({ id: 'r', position: SELLER, capacity: 100 });
    expect(suggestFor(r, [pk('p1', 0.1), pk('p2', 0.2), pk('p3', 0.3)], 3, 2)).toHaveLength(2);
  });
});

describe('the last stop of a rider', () => {
  const leg = (kind: string, status: string, mins: number, from: { lat: number; lng: number } | null, to: { lat: number; lng: number } | null) => ({ kind, status, updatedAt: new Date(2026, 0, 1, 10, mins), from, to });
  it('is where a customer leg ends, and the seller for a pickup not yet collected', () => {
    expect(stopOfLeg(leg('delivery', 'assigned', 0, at(9), at(1)))).toEqual(at(1));
    expect(stopOfLeg(leg('pickup', 'assigned', 0, at(2), at(9)))).toEqual(at(2));
    expect(stopOfLeg(leg('pickup', 'picked_up', 0, at(2), at(9)))).toEqual(at(9));
  });
  it('is the stop of the most recently moved leg that has a pin', () => {
    expect(lastStopOf([leg('delivery', 'assigned', 5, null, at(1)), leg('delivery', 'assigned', 1, null, at(2)), leg('delivery', 'assigned', 9, null, null)])).toEqual(at(1));
    expect(lastStopOf([])).toBeNull();
  });
});

describe('the rider notice', () => {
  it('reads as agreed in both languages, singular and plural', () => {
    expect(returnTripNotice(2).body).toBe('2 pickups near you were added to your round');
    expect(returnTripNotice(1).body).toBe('1 pickup near you was added to your round');
    expect(returnTripNoticeFr(2).body).toBe('2 enlèvements près de vous ont été ajoutés à votre tournée');
    expect(returnTripNoticeFr(1).body).toBe('1 enlèvement près de vous a été ajouté à votre tournée');
  });
});

describe('customerAddressText', () => {
  it('reads a JSON address as the desk does and keeps the phone and pin out', () => {
    const raw = JSON.stringify({ line1: '12 Av. Kasa-Vubu', line2: 'Apt 3', commune: 'Gombe', city: 'Kinshasa', phone: '+243800000000', geo: { lat: -4.3, lng: 15.3 } });
    expect(customerAddressText(raw)).toEqual({ text: '12 Av. Kasa-Vubu, Apt 3, Gombe, Kinshasa', area: 'Gombe' });
  });
  it('falls back to the city, and to the text itself when it is not JSON', () => {
    expect(customerAddressText(JSON.stringify({ line1: 'x', city: 'Lubumbashi' }))).toEqual({ text: 'x, Lubumbashi', area: 'Lubumbashi' });
    expect(customerAddressText('Near the market')).toEqual({ text: 'Near the market', area: null });
    expect(customerAddressText(null)).toEqual({ text: null, area: null });
    expect(customerAddressText(JSON.stringify({ geo: { lat: 1, lng: 2 } }))).toEqual({ text: null, area: null });
  });
});
