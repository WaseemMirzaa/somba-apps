/**
 * Return-trip pickups on the warehouse screens (docs/contracts/return-trip-pickups.md): what the assign modal and the Riders page
 * show about a rider (shift, bag, distance, last seen), the "Suggested pickups" the desk can assign in one click, and the words for
 * them in both languages. Pure: no imports, so `npm test` loads it alone. The server decides everything; nothing here enforces.
 */

export type ShiftState = "on" | "break" | "off";
export type DistanceFrom = "position" | "last_stop";

/** What `logistics:riders` and `warehouse:riders` add to a rider row (all optional: an older server sends none of it). */
export interface RiderTripFacts {
  onShift?: boolean;
  shift?: ShiftState;
  bag?: string;
  bagLoad?: number;
  bagCapacity?: number;
  vehicleType?: string | null;
  /** Kilometres to where the task is collected (the nearer of the rider's position and last stop); null = unknown. */
  distanceKm?: number | null;
  distanceFrom?: DistanceFrom | null;
  /** Seconds since the rider's position was stored; null = never shared. */
  lastSeenSeconds?: number | null;
}

/** One ready, unassigned pickup near a rider (`warehouse:pickupSuggestions`). */
export interface PickupSuggestion {
  taskId: string;
  orderReference: string;
  kind: string;
  km: number;
  from: DistanceFrom;
  boxes: number;
  sellerId: string | null;
  sellerName: string | null;
  address: string | null;
  /** Return pickups: the customer's name and area (an older server sends neither). */
  customerName?: string | null;
  area?: string | null;
  readyAt: string | null;
  createdAt: string;
}

export interface RiderSuggestions {
  riderId: string;
  riderName: string;
  shift: ShiftState;
  bagLoad: number;
  bagCapacity: number;
  bag: string;
  lastSeenSeconds: number | null;
  pickups: PickupSuggestion[];
}

export interface PickupSuggestionsData {
  hubId: string;
  radiusKm: number;
  rule: "least_busy" | "near_rider";
  autoAssign: boolean;
  riders: RiderSuggestions[];
}

/** "0.3 km" / "0,3 km"; under 100 m "< 0.1 km"; "—" when unknown. */
export function kmText(km: number | null | undefined, fr: boolean): string {
  if (km == null || !Number.isFinite(km)) return "—";
  const n = km < 0.1 ? "< 0.1" : km.toFixed(1);
  return `${fr ? n.replace(".", ",") : n} km`;
}

/** The rider's shift in words. */
export function shiftText(shift: ShiftState | undefined, fr: boolean): string {
  if (shift === "on") return fr ? "En service" : "On shift";
  if (shift === "break") return fr ? "En pause" : "On break";
  if (shift === "off") return fr ? "Hors service" : "Off shift";
  return "—";
}

/** The bag as "7/12", from the pieces when the server did not send the text. */
export function bagText(f: Pick<RiderTripFacts, "bag" | "bagLoad" | "bagCapacity">): string {
  if (f.bag) return f.bag;
  return f.bagLoad != null && f.bagCapacity != null ? `${f.bagLoad}/${f.bagCapacity}` : "—";
}

/** `ok` with room, `tight` with one box left or none to spare for a typical leg, `full` at or over capacity. */
export function bagState(load: number | undefined, capacity: number | undefined): "ok" | "tight" | "full" | "unknown" {
  if (load == null || capacity == null || capacity <= 0) return "unknown";
  if (load >= capacity) return "full";
  return load / capacity >= 0.75 ? "tight" : "ok";
}

/** "just now" / "4 min ago" from a number of seconds; "never" when the rider never shared a position. */
export function seenText(seconds: number | null | undefined, fr: boolean): string {
  if (seconds == null || !Number.isFinite(seconds)) return fr ? "jamais" : "never";
  const min = Math.max(0, Math.round(seconds / 60));
  if (min < 1) return fr ? "à l'instant" : "just now";
  if (min < 60) return fr ? `il y a ${min} min` : `${min} min ago`;
  if (min < 1440) return fr ? `il y a ${Math.floor(min / 60)} h` : `${Math.floor(min / 60)} h ago`;
  return fr ? `il y a ${Math.floor(min / 1440)} j` : `${Math.floor(min / 1440)} d ago`;
}

/** Where the distance is measured from, in words. */
export function distanceFromText(from: DistanceFrom | null | undefined, fr: boolean): string {
  if (from === "position") return fr ? "depuis sa position" : "from their position";
  if (from === "last_stop") return fr ? "depuis son dernier arrêt" : "from their last stop";
  return "";
}

/** Riders nearest first (those with no distance last), then by name. A copy: the input is not changed. */
export function sortNearest<T extends { name: string; distanceKm?: number | null }>(riders: readonly T[]): T[] {
  return [...riders].sort((a, b) => {
    const da = a.distanceKm ?? Infinity;
    const db = b.distanceKm ?? Infinity;
    return da - db || a.name.localeCompare(b.name);
  });
}

/** Does any rider of the list carry a distance (the task has a pickup point)? */
export const hasDistances = (riders: readonly { distanceKm?: number | null }[]): boolean => riders.some((r) => r.distanceKm != null);

/** "Ready 12 min ago" / "Prêt depuis 12 min". */
export function readySince(at: string | null | undefined, fr: boolean, now: number = Date.now()): string {
  if (!at) return fr ? "Prêt" : "Ready";
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) return fr ? "Prêt" : "Ready";
  const min = Math.max(0, Math.round((now - t) / 60_000));
  const span = min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} ${fr ? "j" : "d"}`;
  if (fr) return min < 1 ? "Prêt à l'instant" : `Prêt depuis ${span}`;
  return min < 1 ? "Ready just now" : `Ready ${span} ago`;
}

/** "1 box" / "3 boxes". */
export const boxesText = (n: number, fr: boolean): string => {
  const k = Math.max(1, Math.round(n || 1));
  return fr ? `${k} colis` : `${k} box${k === 1 ? "" : "es"}`;
};

/** What the suggestions list tells the desk about the rule in force. */
export function ruleNote(data: Pick<PickupSuggestionsData, "rule" | "autoAssign" | "radiusKm">, fr: boolean): string {
  const radius = kmText(data.radiusKm, fr).replace(/^< /, "");
  if (data.autoAssign && data.rule === "near_rider") {
    return fr
      ? `Attribution « livreur le plus proche » activée : ces enlèvements prêts à moins de ${radius} sont ajoutés automatiquement. Vous pouvez aussi les assigner ici.`
      : `"Nearest rider" auto-assignment is on: ready pickups within ${radius} are added automatically. You can also assign them here.`;
  }
  return fr
    ? `Enlèvements prêts à moins de ${radius} d'un livreur en service qui a de la place dans son sac. Rien n'est assigné tant que vous ne le décidez pas.`
    : `Ready pickups within ${radius} of a rider on shift who has room in their bag. Nothing is assigned until you decide.`;
}

/** An address as readable text: an older server sent a customer address as its JSON text, which is turned into street, commune, city. */
export function readableAddress(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  if (text.startsWith("{")) {
    try {
      const o = JSON.parse(text) as Record<string, unknown>;
      const joined = [o.line1, o.line2, o.commune, o.city].filter((x): x is string => typeof x === "string" && !!x.trim()).join(", ");
      return joined || null;
    } catch {
      /* not JSON after all */
    }
  }
  return text;
}

/**
 * What one suggested pickup row says. A seller pickup: the seller, the order reference beside it, the seller's address. A return
 * pickup: the customer (else the area, else "Customer return"), the reference beside it once, the customer's address (with the area
 * when the address text does not carry it). `readyAt` for a return pickup is when it was created (nobody marks it ready).
 */
export function suggestionRow(p: Pick<PickupSuggestion, "kind" | "orderReference" | "sellerName" | "address" | "customerName" | "area" | "readyAt" | "createdAt">, fr: boolean): { title: string; reference: string | null; subtitle: string | null; readyAt: string | null } {
  const address = readableAddress(p.address);
  if (p.kind === "return_pickup") {
    const area = p.area?.trim() || null;
    const subtitle = [address, area && !(address ?? "").includes(area) ? area : null].filter(Boolean).join(" · ") || null;
    return { title: p.customerName?.trim() || area || (fr ? "Retour client" : "Customer return"), reference: p.orderReference, subtitle, readyAt: p.readyAt ?? p.createdAt ?? null };
  }
  const seller = p.sellerName?.trim() || null;
  return { title: seller ?? p.orderReference, reference: seller ? p.orderReference : null, subtitle: address, readyAt: p.readyAt };
}
