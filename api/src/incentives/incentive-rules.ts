import type { DeliveryKind, EarningBasis } from '../database/entities';
import { num } from '../common/validate';

/**
 * The per-parcel incentive rules as pure functions (no I/O): which trace events earn what, the pay period, the money maths.
 * `IncentivesService` reads and writes around them; `incentive-rules.spec.ts` pins every rule (docs/contracts/rider-incentives.md §2).
 *
 * The unit is the parcel (a box label; a leg with none counts 1). A pickup earns when the warehouse scans the parcel in (it
 * proves the parcel arrived), a delivery when the customer's code confirms the handover. Failed attempts, transfers, hand-overs
 * between riders, rows rebuilt from old task timestamps and legs closed by hand earn nothing.
 */

/** The legs a rider carries TO a warehouse that earn a pickup credit when scanned in (a transfer between warehouses earns 0). */
export const PICKUP_KINDS: readonly DeliveryKind[] = ['pickup', 'return_pickup'];
/** The legs that end with the rider handing parcels to a person: a customer, or the seller on a return to seller. */
export const HANDOVER_KINDS: readonly DeliveryKind[] = ['delivery', 'express', 'return_to_seller', 'replacement_delivery'];

/** The part of a trace row the rules read. */
export interface CreditEvent {
  type: string;
  kind: string;
  riderId: string | null;
  meta?: Record<string, unknown> | null;
}

/**
 * The credits one trace event earns, by basis. `scanned_in` of a pickup / return pickup leg: one pickup. `delivered` of a customer
 * leg: one delivery; an express leg, which the rider collected from the seller and brought to the customer in one go, earns BOTH.
 * Nothing for a row with no rider, a rebuilt (`backfilled`) row or a leg an operator closed by hand (`manual`: no scan, no code proves it).
 */
export function creditsOf(e: CreditEvent): EarningBasis[] {
  if (!e.riderId || e.meta?.backfilled || e.meta?.manual) return [];
  if (e.type === 'scanned_in') return (PICKUP_KINDS as readonly string[]).includes(e.kind) ? ['pickup'] : [];
  if (e.type === 'delivered') {
    if (e.kind === 'express') return ['pickup', 'delivery'];
    return (HANDOVER_KINDS as readonly string[]).includes(e.kind) ? ['delivery'] : [];
  }
  return [];
}

/** Largest per-parcel rate an admin can enter, in USD. */
export const RATE_MAX_USD = 100;

/** A per-parcel rate in USD: a number from 0 to {@link RATE_MAX_USD} with at most two decimals. */
export function rateUsd(v: unknown, label: string): number {
  const n = num(v, label, { min: 0, max: RATE_MAX_USD });
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) throw new Error(`${label} must have at most two decimals.`);
  return Math.round(n * 100) / 100;
}

/** Money to cents (the amount is parcels x rate, rounded once). */
export const cents = (usd: number): number => Math.round((usd + Number.EPSILON) * 100) / 100;
export const amountOf = (parcels: number, rateUsd: number): number => cents(parcels * rateUsd);

/** The rate in force: the warehouse's own when it set one (even 0), else the platform's. */
export const effectiveRate = (hubRate: number | null | undefined, platformRate: number): number => (typeof hubRate === 'number' && Number.isFinite(hubRate) ? hubRate : platformRate);

/** The codes of a ledger row's `parcelIds` JSON. */
export function codesOf(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

// ── pay periods ──────────────────────────────────────────────────────────────

export const INCENTIVE_PERIODS = ['weekly'] as const;
export type IncentivePeriod = (typeof INCENTIVE_PERIODS)[number];
export const DEFAULT_PERIOD: IncentivePeriod = 'weekly';

const DAY_MS = 86_400_000;

const safeZone = (tz: string | null | undefined): string => {
  if (!tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
};

/** Calendar parts of an instant in a time zone (weekday ISO 1..7). */
function zoned(at: Date, tz: string): { y: number; m: number; d: number; weekday: number; h: number; mi: number; s: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const get = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  const weekday = ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 } as Record<string, number>)[get('weekday')] ?? 1;
  return { y: Number(get('year')), m: Number(get('month')), d: Number(get('day')), weekday, h: Number(get('hour')), mi: Number(get('minute')), s: Number(get('second')) };
}

/** Offset of a zone from UTC at an instant, in ms (local wall clock minus UTC). */
function offsetMs(at: Date, tz: string): number {
  const p = zoned(at, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant of local midnight of a calendar day in a zone. */
function zonedMidnight(y: number, m: number, d: number, tz: string): Date {
  const wall = Date.UTC(y, m - 1, d);
  let t = wall - offsetMs(new Date(wall), tz);
  t = wall - offsetMs(new Date(t), tz); // once more: the offset can differ across a clock change
  return new Date(t);
}

/**
 * The pay period an instant falls in: from Monday 00:00 to the next Monday 00:00 in the warehouse's time zone (UTC when it has none).
 * `end` is exclusive.
 */
export function periodOf(at: Date, timezone?: string | null, period: IncentivePeriod = 'weekly'): { start: Date; end: Date } {
  void period; // 'weekly' is the only period today; the argument is the place a second one would go
  const tz = safeZone(timezone);
  const startOf = (instant: Date): Date => {
    const p = zoned(instant, tz);
    const day = new Date(Date.UTC(p.y, p.m - 1, p.d - (p.weekday - 1)));
    return zonedMidnight(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), tz);
  };
  const start = startOf(at);
  // Noon of the following Monday is safely inside that day even across a clock change.
  const end = startOf(new Date(start.getTime() + 7 * DAY_MS + 12 * 3_600_000));
  return { start, end };
}

/** "Today" as the rider sees it: from local midnight to the next, in the warehouse's time zone. */
export function dayOf(at: Date, timezone?: string | null): { start: Date; end: Date } {
  const tz = safeZone(timezone);
  const p = zoned(at, tz);
  const start = zonedMidnight(p.y, p.m, p.d, tz);
  const n = zoned(new Date(start.getTime() + DAY_MS + 12 * 3_600_000), tz);
  return { start, end: zonedMidnight(n.y, n.m, n.d, tz) };
}

/** The part of a trace row a parcel count reads. */
export interface CountEvent extends CreditEvent {
  parcelIds?: string | null;
}

/**
 * Parcels a rider carried, from their trace rows: `pickups` (brought to a warehouse) and `deliveries` (handed over), by the same
 * rules as the credits (so an express handover counts on both sides) whether or not incentives are switched on. A box is counted once
 * per leg kind and basis (the sibling orders of one label set repeat the same codes); a leg with no label counts 1.
 */
export function countParcels(events: readonly CountEvent[]): { pickups: number; deliveries: number } {
  const seen = new Set<string>();
  const n = { pickup: 0, delivery: 0 };
  for (const e of events) {
    const codes = codesOf(e.parcelIds);
    for (const basis of creditsOf(e)) {
      if (!codes.length) {
        n[basis] += 1;
        continue;
      }
      for (const c of codes) {
        const key = `${basis}|${e.kind}|${c}`;
        if (seen.has(key)) continue;
        seen.add(key);
        n[basis] += 1;
      }
    }
  }
  return { pickups: n.pickup, deliveries: n.delivery };
}
