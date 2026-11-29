import { POSITION_FRESH_MINUTES, POSITION_MIN_METERS, POSITION_MIN_SECONDS, freshPosition, shouldStore, validPosition } from './position';

describe('rider position rules (pure)', () => {
  const t0 = new Date('2026-11-29T10:00:00Z');
  const here = { lat: -4.3, lng: 15.3 };
  /** About `m` metres north of `here` (1 degree of latitude is 111.2 km). */
  const north = (m: number) => ({ lat: here.lat + m / 111_195, lng: here.lng });
  const prev = { ...here, at: t0 };

  it('the first reading is always stored', () => {
    expect(shouldStore(null, here, t0)).toBe(true);
    expect(shouldStore({ lat: null, lng: null, at: null }, here, t0)).toBe(true);
  });

  it('after that: 15 seconds or 30 metres, either one', () => {
    const at = (s: number) => new Date(t0.getTime() + s * 1000);
    expect(POSITION_MIN_SECONDS).toBe(15);
    expect(POSITION_MIN_METERS).toBe(30);
    expect(shouldStore(prev, here, at(14))).toBe(false);
    expect(shouldStore(prev, north(29), at(14))).toBe(false);
    expect(shouldStore(prev, north(31), at(1))).toBe(true);
    expect(shouldStore(prev, here, at(15))).toBe(true);
    expect(shouldStore(prev, here, at(-1))).toBe(false); // stored times are rounded to the second: a moment "earlier" is not a clock gone back
    expect(shouldStore(prev, here, at(-60))).toBe(true); // a clock that went backwards
  });

  it('validates a pair of coordinates (numbers or numeric strings, inside the globe)', () => {
    expect(validPosition(-4.3, 15.3)).toEqual({ lat: -4.3, lng: 15.3 });
    expect(validPosition('-4.3', '15.3')).toEqual({ lat: -4.3, lng: 15.3 });
    for (const bad of [[91, 0], [0, -181], [NaN, 0], ['', ''], [null, 1], [undefined, undefined], ['a', 'b']]) expect(validPosition(bad[0], bad[1])).toBeNull();
  });

  it('a stored position describes "where the rider was" only while it is recent', () => {
    expect(POSITION_FRESH_MINUTES).toBe(30);
    expect(freshPosition({ ...here, at: t0 }, new Date(t0.getTime() + 29 * 60_000))).toEqual(here);
    expect(freshPosition({ ...here, at: t0 }, new Date(t0.getTime() + 31 * 60_000))).toBeNull();
    expect(freshPosition({ lat: null, lng: null, at: null }, t0)).toBeNull();
    expect(freshPosition(null, t0)).toBeNull();
  });
});
