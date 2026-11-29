/**
 * The trace ledger on the staff pages (`trace:list`, `trace:export`, docs/contracts/rider-trace.md): row shape, labels in both
 * languages, and the small text helpers the timeline and the rider history share. Pure: no imports, so `npm test` loads it alone.
 */

export type TraceType = "assigned" | "unassigned" | "picked_up" | "in_transit" | "delivered" | "failed" | "scanned_in" | "voided" | "returned";

/** A row as `trace:list` sends it (times are ISO strings on the wire). */
export interface TraceRow {
  id: string;
  taskId: string;
  orderId: string;
  orderReference: string;
  kind: string;
  type: TraceType;
  at: string;
  riderId: string | null;
  riderName: string | null;
  actorId: string | null;
  actorRole: string | null;
  actorName: string | null;
  hubId: string | null;
  lat: number | null;
  lng: number | null;
  parcelCount: number;
  parcelIds: string[];
  reason: string | null;
  backfilled: boolean;
  nextRiderId: string | null;
  nextRiderName: string | null;
}

export interface TracePage {
  items: TraceRow[];
  nextCursor: string | null;
}

type L = { en: string; fr: string };
const pick = (l: L, fr: boolean) => (fr ? l.fr : l.en);

const TYPE: Record<TraceType, L> = {
  assigned: { en: "Given to a rider", fr: "Confiée à un livreur" },
  unassigned: { en: "Taken off a rider", fr: "Retirée à un livreur" },
  picked_up: { en: "Picked up", fr: "Récupérée" },
  in_transit: { en: "On the way", fr: "En route" },
  delivered: { en: "Handed over", fr: "Remise" },
  failed: { en: "Failed attempt", fr: "Tentative échouée" },
  scanned_in: { en: "Scanned in at the warehouse", fr: "Scannée à l'entrepôt" },
  voided: { en: "Cancelled", fr: "Annulée" },
  returned: { en: "Returned to the seller", fr: "Renvoyée au vendeur" },
};

/** The rows a rider's own list shows: what they collected, handed over or failed (not the desk's hand-overs). */
export const RIDER_WORK_TYPES: readonly TraceType[] = ["picked_up", "delivered", "scanned_in", "failed"];

export const traceLabel = (type: string, fr: boolean): string => (TYPE[type as TraceType] ? pick(TYPE[type as TraceType], fr) : type.replace(/_/g, " "));

const ROLE: Record<string, L> = {
  system: { en: "Automatic", fr: "Automatique" },
  rider: { en: "Rider", fr: "Livreur" },
  warehouse_staff: { en: "Warehouse", fr: "Entrepôt" },
  admin: { en: "Admin", fr: "Admin" },
  admin_operations: { en: "Operations", fr: "Opérations" },
};

/** Who did it: the person's name, else what they are ("Automatic" for the system); "" when it was not recorded. */
export function actorText(row: Pick<TraceRow, "actorName" | "actorRole">, fr: boolean): string {
  if (row.actorName) return row.actorName;
  const role = row.actorRole ?? "";
  return ROLE[role] ? pick(ROLE[role], fr) : "";
}

const REASON: Record<string, L> = {
  "Order cancelled": { en: "Order cancelled", fr: "Commande annulée" },
  "Seller cancelled": { en: "Seller cancelled", fr: "Annulé par le vendeur" },
  Refunded: { en: "Refunded", fr: "Remboursée" },
  "Returned to seller": { en: "Returned to seller", fr: "Renvoyé au vendeur" },
  "Removed from run": { en: "Removed from the run", fr: "Retiré de la tournée" },
  "Moved to another run": { en: "Moved to another run", fr: "Déplacé vers une autre tournée" },
};

/** The reason in the viewer's language: the sentences the server writes are translated, what a rider typed stays as typed. */
export function reasonText(reason: string | null | undefined, fr: boolean): string {
  const r = (reason ?? "").trim();
  if (!r) return "";
  if (REASON[r]) return pick(REASON[r], fr);
  const missing = /^Parcel missing from run (.+?)\.?$/.exec(r);
  if (missing) return fr ? `Colis manquant dans la tournée ${missing[1]}` : `Parcel missing from run ${missing[1]}`;
  return r;
}

/** A map link for where the rider was (no key needed), or null when no position was known. */
export function placeLink(lat: number | null | undefined, lng: number | null | undefined): string | null {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
}

/** "2 parcels" / "1 parcel" (a leg with no label counts 1). */
export function parcelsText(count: number, fr: boolean): string {
  const n = Math.max(1, Math.round(count || 1));
  return fr ? `${n} colis` : `${n} parcel${n === 1 ? "" : "s"}`;
}

/** The sentence under a timeline row: who held it, who did it, the reason. Empty parts are left out. */
export function traceDetail(row: TraceRow, fr: boolean): string {
  const parts: string[] = [];
  if (row.riderName) {
    parts.push(row.type === "unassigned" && row.nextRiderName ? `${row.riderName} → ${row.nextRiderName}` : `${fr ? "Livreur" : "Rider"}: ${row.riderName}`);
  } else if (row.type === "unassigned" && row.nextRiderName) {
    parts.push(`→ ${row.nextRiderName}`);
  }
  const by = actorText(row, fr);
  if (by && by !== row.riderName) parts.push(`${fr ? "par" : "by"} ${by}`);
  const why = reasonText(row.reason, fr);
  if (why) parts.push(why);
  if (row.backfilled) parts.push(fr ? "reconstitué" : "rebuilt from task times");
  return parts.join(" · ");
}

/** "just now" / "5 min ago" / "3 h ago" / "2 d ago" for the last time a rider shared their position ("—" = never). */
export function lastSeenText(at: string | null | undefined, fr: boolean, now: number = Date.now()): string {
  if (!at) return "—";
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) return "—";
  const min = Math.max(0, Math.round((now - t) / 60_000));
  if (min < 1) return fr ? "à l'instant" : "just now";
  if (min < 60) return fr ? `il y a ${min} min` : `${min} min ago`;
  if (min < 1440) return fr ? `il y a ${Math.floor(min / 60)} h` : `${Math.floor(min / 60)} h ago`;
  return fr ? `il y a ${Math.floor(min / 1440)} j` : `${Math.floor(min / 1440)} d ago`;
}

/** Pages joined without repeating a row (a live refresh can overlap the page the viewer already has). */
export function mergeRows(have: TraceRow[], more: TraceRow[]): TraceRow[] {
  const seen = new Set(have.map((r) => r.id));
  return [...have, ...more.filter((r) => !seen.has(r.id))];
}

/** Who may read the trace of a rider over a period: the desk admins, supervisors and managers (the server decides too). */
export function mayReadRiderTrace(role: string | null | undefined, tier: string | null | undefined): boolean {
  if (role === "admin" || role === "admin_operations") return true;
  return role === "warehouse_staff" && (tier === "supervisor" || tier === "manager");
}

/** Who may read the trace of a task or an order: the desk admins and the warehouse staff. */
export function mayReadTrace(role: string | null | undefined): boolean {
  return role === "admin" || role === "admin_operations" || role === "warehouse_staff";
}

/** 'YYYY-MM-DD' of a day `back` days before `from` in the viewer's time zone (default: today), for the period inputs. */
export function dayInputValue(back = 0, from: Date = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() - back);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
