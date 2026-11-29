import { GeoPoint, haversineKm, isGeoPoint } from '../common/geo/geo';
import { num } from '../common/validate';
import { VEHICLE_TYPES, VehicleType } from '../rider-compliance/rules';

/**
 * Return-trip pickups (R6 / T3) as pure functions (no I/O): the bag capacity per vehicle, how much a rider carries, how far a rider is
 * from a pickup, and who is the nearest rider that can take it. The services around them only read and write.
 *
 * The promise to the client stays: the WAREHOUSE assigns, the rider never claims from a pool and chooses any route. Everything here
 * is a way for the warehouse (or its auto-assignment rule) to pick WHOM to give a ready pickup to, or to suggest it to the desk.
 */

// ── settings ─────────────────────────────────────────────────────────────────

/** The boxes a rider's bag holds, by vehicle type. */
export type BagCapacity = Record<VehicleType, number>;

/** Defaults when a warehouse has not set its own: a bike's box bag holds 12 parcels, a car 40, a van or truck 200. */
export const DEFAULT_BAG_CAPACITY: Readonly<BagCapacity> = { bicycle: 12, scooter: 12, motorbike: 12, car: 40, van: 200, truck: 200, other: 12 };
/** A rider with no vehicle record (or no type on it) carries this many boxes. */
export const NO_VEHICLE_CAPACITY = 12;
export const BAG_CAPACITY_MAX = 1000;

export const RETURN_TRIP_RADIUS_DEFAULT = 3;
export const RETURN_TRIP_RADIUS_MIN = 0.5;
export const RETURN_TRIP_RADIUS_MAX = 50;

/** The capacities in force: the defaults overlaid with what a warehouse saved (stored as JSON; unreadable or unknown keys are ignored). */
export function parseBagCapacity(raw: string | Record<string, unknown> | null | undefined): BagCapacity {
  const out: BagCapacity = { ...DEFAULT_BAG_CAPACITY };
  let saved: unknown = raw;
  if (typeof raw === 'string') {
    try {
      saved = JSON.parse(raw);
    } catch {
      saved = null;
    }
  }
  if (saved && typeof saved === 'object') {
    for (const t of VEHICLE_TYPES) {
      const n = Number((saved as Record<string, unknown>)[t]);
      if (Number.isInteger(n) && n >= 1 && n <= BAG_CAPACITY_MAX) out[t] = n;
    }
  }
  return out;
}

/** Validate a patch of capacities (partial: only the types sent change) onto the current ones. Throws a sentence safe to show. */
export function mergeBagCapacity(current: BagCapacity, patch: unknown): BagCapacity {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Bag capacity must give a number of parcels per vehicle type.');
  const out: BagCapacity = { ...current };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (!(VEHICLE_TYPES as readonly string[]).includes(k)) throw new Error(`Bag capacity: unknown vehicle type "${k}".`);
    out[k as VehicleType] = num(v, 'Bag capacity', { min: 1, max: BAG_CAPACITY_MAX, int: true });
  }
  return out;
}

/** The bag capacity of a rider by the type of their vehicle record (none, or a type we do not know: {@link NO_VEHICLE_CAPACITY}). */
export function bagCapacityOf(vehicleType: string | null | undefined, caps: BagCapacity): number {
  return vehicleType && (VEHICLE_TYPES as readonly string[]).includes(vehicleType) ? caps[vehicleType as VehicleType] : NO_VEHICLE_CAPACITY;
}

/** The radius in km: a number from 0.5 to 50. */
export const radiusOf = (x: unknown): number => num(x, 'Return-trip radius (km)', { min: RETURN_TRIP_RADIUS_MIN, max: RETURN_TRIP_RADIUS_MAX });

// ── what a rider carries ─────────────────────────────────────────────────────

/** The boxes of one leg: its live parcel labels, or 1 when it carries none. */
export const boxesOfLeg = (codes: readonly string[]): number => Math.max(1, codes.length);

/**
 * How many boxes a rider holds: the distinct labels over their open legs (the orders of one label set each have a leg but share the
 * same boxes, so a code counts once), plus 1 for every leg that carries no label.
 */
export function bagLoad(legs: readonly { codes: readonly string[] }[]): number {
  const seen = new Set<string>();
  let unlabelled = 0;
  for (const l of legs) {
    if (!l.codes.length) unlabelled++;
    for (const c of l.codes) seen.add(c);
  }
  return seen.size + unlabelled;
}

/** "7/12". */
export const bagLabel = (load: number, capacity: number): string => `${load}/${capacity}`;

// ── what a leg is, to the rule ───────────────────────────────────────────────

/** The legs `near_rider` matches to a nearby rider: a seller pickup and a customer's return pickup. Everything else keeps `least_busy`. */
export const NEAR_KINDS: readonly string[] = ['pickup', 'return_pickup'];

/**
 * May auto-assignment give this leg out now? An express leg waits for the seller's "Package Ready" (a rider sent earlier would only
 * wait at the door); under `near_rider` so does a seller pickup. A customer's return pickup has no seller to wait for.
 */
export function isReadyToAssign(task: { kind: string; readyAt?: Date | null }, rule: string): boolean {
  if (task.kind === 'express') return !!task.readyAt;
  if (rule === 'near_rider' && task.kind === 'pickup') return !!task.readyAt;
  return true;
}

/** Does `near_rider` pick the rider of this leg (rather than `least_busy`)? */
export const usesNearRider = (task: { kind: string }, rule: string): boolean => rule === 'near_rider' && NEAR_KINDS.includes(task.kind);

// ── distance and choice ──────────────────────────────────────────────────────

/** A rider as the return-trip rules see them. Positions arrive already checked for freshness (see `trace/position.ts`). */
export interface NearRider {
  id: string;
  name: string;
  /** Open legs (assigned, picked up, in transit): the tie-break after distance. */
  open: number;
  /** Boxes carried now (see {@link bagLoad}) and the bag's size. */
  load: number;
  capacity: number;
  /** Clocked in and not on a break. */
  onShift: boolean;
  /** The rider's last position when it is recent (null = never shared or stale). */
  position: GeoPoint | null;
  /** Where the rider ends their open legs: the stop of the leg they worked on last (null = no open leg with a map pin). */
  lastStop: GeoPoint | null;
}

export type DistanceFrom = 'position' | 'last_stop';

/** Kilometres from a point to the nearer of the rider's fresh position and their last stop, and which of the two it is. Null when neither is known. */
export function distanceFor(point: GeoPoint | null | undefined, rider: Pick<NearRider, 'position' | 'lastStop'>): { km: number; from: DistanceFrom } | null {
  if (!point || !isGeoPoint(point)) return null;
  const options: { km: number; from: DistanceFrom }[] = [];
  if (rider.position && isGeoPoint(rider.position)) options.push({ km: haversineKm(point, rider.position), from: 'position' });
  if (rider.lastStop && isGeoPoint(rider.lastStop)) options.push({ km: haversineKm(point, rider.lastStop), from: 'last_stop' });
  if (!options.length) return null;
  return options.sort((a, b) => a.km - b.km || (a.from === 'position' ? -1 : 1))[0];
}

/** Kilometres, one decimal at most as clients show it (the raw number is kept for sorting). */
export const roundKm = (km: number): number => Math.round(km * 10) / 10;

/** Room for `boxes` more boxes? */
export const hasRoom = (r: Pick<NearRider, 'load' | 'capacity'>, boxes: number): boolean => r.load + boxes <= r.capacity;

/**
 * The rule `near_rider`: among riders who are clocked in and have room for the leg's boxes, the one nearest to the pickup point, if
 * within `radiusKm` (distance = the nearer of their fresh position and their last stop). Ties go to fewer open legs, then to the
 * name and id so the choice is the same every time. Null when nobody qualifies: the caller falls back to `least_busy`.
 */
export function pickNearest<R extends NearRider>(point: GeoPoint | null | undefined, boxes: number, riders: readonly R[], radiusKm: number): { rider: R; km: number; from: DistanceFrom } | null {
  const ranked = riders
    .filter((r) => r.onShift && hasRoom(r, boxes))
    .map((rider) => ({ rider, d: distanceFor(point, rider) }))
    .filter((x): x is { rider: R; d: { km: number; from: DistanceFrom } } => !!x.d && x.d.km <= radiusKm)
    .sort((a, b) => a.d.km - b.d.km || a.rider.open - b.rider.open || a.rider.name.localeCompare(b.rider.name) || a.rider.id.localeCompare(b.rider.id));
  const best = ranked[0];
  return best ? { rider: best.rider, km: best.d.km, from: best.d.from } : null;
}

/** A ready pickup waiting for a rider, as the suggestions see it. */
export interface WaitingPickup {
  id: string;
  point: GeoPoint | null;
  boxes: number;
  readyAt: Date | null;
}

/**
 * The pickups worth offering one rider: they must be on shift, the pickup within the radius, and the bag must have room (the boxes of
 * the offers already counted: offering three pickups of 5 boxes to a rider with 4 spare would be a lie). Nearest first.
 */
export function suggestFor(rider: NearRider, pickups: readonly WaitingPickup[], radiusKm: number, limit = 10): { pickup: WaitingPickup; km: number; from: DistanceFrom }[] {
  if (!rider.onShift) return [];
  const near = pickups
    .map((pickup) => ({ pickup, d: distanceFor(pickup.point, rider) }))
    .filter((x): x is { pickup: WaitingPickup; d: { km: number; from: DistanceFrom } } => !!x.d && x.d.km <= radiusKm)
    .sort((a, b) => a.d.km - b.d.km || (+(a.pickup.readyAt ?? 0) - +(b.pickup.readyAt ?? 0)) || a.pickup.id.localeCompare(b.pickup.id));
  const out: { pickup: WaitingPickup; km: number; from: DistanceFrom }[] = [];
  let load = rider.load;
  for (const x of near) {
    if (load + x.pickup.boxes > rider.capacity) continue;
    load += x.pickup.boxes;
    out.push({ pickup: x.pickup, km: x.d.km, from: x.d.from });
    if (out.length >= limit) break;
  }
  return out;
}

/** What a stop of a leg is, to find "the last stop" of a rider's open legs. */
export interface LegStop {
  kind: string;
  status: string;
  updatedAt: Date;
  /** Where the leg starts and ends (map pins; null = none). */
  from: GeoPoint | null;
  to: GeoPoint | null;
}

/**
 * Where the rider will be when they finish a leg: the customer, the seller or the warehouse it ends at. A hub-bound leg the rider has
 * not collected yet (an assigned pickup or return pickup) still has its first stop ahead of the rider.
 */
export function stopOfLeg(l: Pick<LegStop, 'kind' | 'status' | 'from' | 'to'>): GeoPoint | null {
  const hubBound = ['pickup', 'transfer', 'return_pickup', 'return_transfer'].includes(l.kind);
  return hubBound && l.status === 'assigned' ? (l.from ?? l.to) : (l.to ?? l.from);
}

/** The last stop of a rider's open legs: the stop of the leg they were given or moved most recently that has a map pin. */
export function lastStopOf(legs: readonly LegStop[]): GeoPoint | null {
  const sorted = [...legs].sort((a, b) => +b.updatedAt - +a.updatedAt);
  for (const l of sorted) {
    const p = stopOfLeg(l);
    if (p && isGeoPoint(p)) return p;
  }
  return null;
}

/** The notice a rider gets when pickups were added to their round (one per batch). EN; the French is in `notifications/localize.ts`. */
export const returnTripNotice = (n: number): { title: string; body: string } => ({
  title: 'Pickups near you',
  body: n === 1 ? '1 pickup near you was added to your round' : `${n} pickups near you were added to your round`,
});
export const returnTripNoticeFr = (n: number): { title: string; body: string } => ({
  title: 'Enlèvements près de vous',
  body: n === 1 ? '1 enlèvement près de vous a été ajouté à votre tournée' : `${n} enlèvements près de vous ont été ajoutés à votre tournée`,
});

/**
 * A customer address (the order's `shippingAddress`, a JSON object or free text) as the desk reads it: street lines, commune, city
 * joined by commas, the same text the task view shows. Never the phone, the map pin or any other field. `area` is the commune or city.
 */
export function customerAddressText(raw: string | null | undefined): { text: string | null; area: string | null } {
  if (!raw || !raw.trim()) return { text: null, area: null };
  try {
    const a = JSON.parse(raw) as unknown;
    if (a && typeof a === 'object' && !Array.isArray(a)) {
      const o = a as Record<string, unknown>;
      const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
      const text = [o.line1, o.line2, o.commune, o.city].map(str).filter((x): x is string => !!x).join(', ');
      return { text: text || null, area: str(o.commune) ?? str(o.city) };
    }
  } catch {
    /* free-text address */
  }
  return { text: raw.trim(), area: null };
}
