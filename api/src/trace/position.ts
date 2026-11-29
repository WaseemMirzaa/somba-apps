import { GeoPoint, cleanPoint, haversineKm } from '../common/geo/geo';

/** A rider's stored position is rewritten only when this much time has passed since the last write... */
export const POSITION_MIN_SECONDS = 15;
/** ...or when they have moved at least this far (metres). Either is enough. */
export const POSITION_MIN_METERS = 30;
/** A position older than this is not attached to a trace row (the rider may be elsewhere by now). */
export const POSITION_FRESH_MINUTES = 30;

/** Differences in time smaller than this (behind the stored time) are rounding, not a clock that went backwards. */
const CLOCK_SKEW_MS = 5000;

export interface StoredPosition {
  lat: number | null;
  lng: number | null;
  at: Date | null;
}

/** Pure: the point if it is a real coordinate pair (finite, in range; numbers or numeric strings), else null. */
export const validPosition = (lat: unknown, lng: unknown): GeoPoint | null => cleanPoint(lat, lng);

/**
 * Pure: should this reading be written to the database? The first reading always; after that when {@link POSITION_MIN_SECONDS}
 * passed since the last write, or the rider moved {@link POSITION_MIN_METERS} or more. A clock that went backwards counts as elapsed.
 */
export function shouldStore(prev: StoredPosition | null, next: GeoPoint, now: Date): boolean {
  if (!prev || prev.lat == null || prev.lng == null || !prev.at) return true;
  const elapsed = now.getTime() - prev.at.getTime();
  // MySQL keeps whole seconds (and rounds), so a reading a moment after a stored one can look up to a second "earlier": only a clock
  // that is clearly behind counts as elapsed.
  if (elapsed < -CLOCK_SKEW_MS || elapsed >= POSITION_MIN_SECONDS * 1000) return true;
  return haversineKm({ lat: prev.lat, lng: prev.lng }, next) * 1000 >= POSITION_MIN_METERS;
}

/** Pure: the stored position when it is recent enough to describe where the rider was just now, else null. */
export function freshPosition(p: StoredPosition | null | undefined, now: Date = new Date()): GeoPoint | null {
  if (!p || p.lat == null || p.lng == null || !p.at) return null;
  const age = now.getTime() - p.at.getTime();
  if (age > POSITION_FRESH_MINUTES * 60_000) return null;
  return { lat: p.lat, lng: p.lng };
}
