/**
 * Rider pay on the staff pages (`riderPay:*`, `rider:earnings`, docs/contracts/rider-incentives.md): row shapes, labels in both
 * languages, who may do what, and the small text helpers the admin and the warehouse pages share.
 * Pure: no imports, so `npm test` loads it alone.
 */

export type PayStatus = "pending" | "approved" | "sending" | "paid" | "voided";

/** A pay period as the server names it: `key` is the date of its Monday (`2026-11-23`). */
export interface PayPeriod {
  key: string;
  start: string;
  end: string;
}

export interface PayTotals {
  pickups: number;
  deliveries: number;
  parcels: number;
  amountUsd: number;
  pendingUsd: number;
  approvedUsd: number;
  /** Locked in a mobile-money payout that pawaPay has not settled yet (absent from an older API). */
  sendingUsd?: number;
  paidUsd: number;
  lines: number;
}

/** One rider of a period (`riderPay:list` without a rider). */
export interface PayRiderRow extends PayTotals {
  riderId: string;
  riderName: string;
  hubId: string | null;
  hubName: string | null;
  /** `mixed` = lines at different steps. */
  status: PayStatus | "mixed";
  /** Payout number: ALWAYS masked here (`+243 81 ••• ••78`); finance reads it in full only inside the edit dialog. Absent from an older API. */
  hasPayoutAccount?: boolean;
  payoutPhoneMasked?: string | null;
  payoutOperator?: string | null;
  payoutOperatorLabel?: string | null;
  /** The newest mobile-money payout of this rider (finance only: a manager's list has none). */
  lastPayout?: PayoutSummary | null;
}

export type PayoutStatus = "requested" | "sending" | "paid" | "failed";

export interface PayoutSummary {
  id: string;
  reference: string;
  status: PayoutStatus;
  amountUsd: number;
  failureReason: string | null;
  createdAt: string;
  paidAt: string | null;
}

/** One payout of the history (`riderPay:payouts`). */
export interface PayoutRow extends PayoutSummary {
  riderId: string;
  riderName?: string;
  lineCount: number;
  phoneMasked: string;
  provider: string;
  operatorLabel: string | null;
  receiptRef: string | null;
}

/** A rider's payout account as finance edits it (`riderPay:payoutAccount`). */
export interface PayoutAccount {
  phone: string | null;
  phoneFormatted: string | null;
  phoneMasked: string | null;
  operator: string | null;
  operatorLabel: string | null;
  predicts: boolean;
  operators: { code: string; label: string }[];
}

export interface PayList {
  period: PayPeriod;
  periods: string[];
  enabled: boolean;
  rates: { pickupUsd: number; deliveryUsd: number };
  riders: PayRiderRow[];
  totals: PayTotals;
  canManage: boolean;
  /** Can a payout be sent now? `reason` is the text of the disabled button when not. Absent from an older API. */
  mobileMoney?: { connected: boolean; reason: string | null };
}

/** One line of a rider's pay (`riderPay:list` with a rider, `rider:earnings`). */
export interface PayLine {
  id: string;
  riderId: string;
  riderName?: string;
  hubId: string | null;
  orderReference: string;
  kind: string;
  basis: "pickup" | "delivery";
  parcels: number;
  rateUsd: number;
  amountUsd: number;
  status: PayStatus;
  earnedAt: string;
  periodStart: string;
  paidAt: string | null;
  paidRef: string | null;
  voidReason: string | null;
  /** An adjustment line (a reversed delivery clawed back): the paid line it adjusts. Its amount and parcels are negative. */
  adjustsId?: string | null;
  adjustReason?: string | null;
  payoutId?: string | null;
  payoutNote?: string | null;
}

export interface PayLines {
  period: PayPeriod;
  rider: { id: string; name: string; hubId: string | null };
  lines: PayLine[];
  nextCursor: string | null;
  canManage: boolean;
}

export interface HubRates {
  platform: { pickupUsd: number; deliveryUsd: number };
  canManage: boolean;
  hubs: { hubId: string; name: string; city: string | null; ratePickupUsd: number | null; rateDeliveryUsd: number | null }[];
}

type L = { en: string; fr: string };
const pick = (l: L, fr: boolean) => (fr ? l.fr : l.en);

const STATUS: Record<PayStatus | "mixed", L> = {
  pending: { en: "Pending", fr: "En attente" },
  approved: { en: "Approved", fr: "Approuvé" },
  sending: { en: "Sending…", fr: "Envoi en cours…" },
  paid: { en: "Paid", fr: "Payé" },
  voided: { en: "Voided", fr: "Annulé" },
  mixed: { en: "Mixed", fr: "Mixte" },
};
export const payStatusLabel = (s: string, fr: boolean): string => (STATUS[s as PayStatus] ? pick(STATUS[s as PayStatus], fr) : s);

export const payStatusVariant = (s: string): "warning" | "info" | "success" | "danger" | "default" =>
  s === "pending" ? "warning" : s === "approved" || s === "sending" ? "info" : s === "paid" ? "success" : s === "voided" ? "danger" : "default";

const BASIS: Record<string, L> = { pickup: { en: "Pickup", fr: "Collecte" }, delivery: { en: "Delivery", fr: "Livraison" } };
export const payBasisLabel = (b: string, fr: boolean): string => (BASIS[b] ? pick(BASIS[b], fr) : b);

/** Who may approve, pay, void and set a warehouse's rates: the super admin and finance. */
export const mayManagePay = (role: string | null | undefined): boolean => role === "admin" || role === "admin_finance";

/** Who may read the rider pay screens: finance, and a warehouse manager (their own warehouse, read-only). */
export const mayReadPay = (role: string | null | undefined, tier?: string | null): boolean => mayManagePay(role) || (role === "warehouse_staff" && tier === "manager");

/** "23 Nov – 29 Nov 2026" from a period (the server names a week by its Monday; the Sunday is the last day). */
export function periodLabel(p: { key: string }, fr: boolean): string {
  const start = Date.parse(`${p.key}T00:00:00Z`);
  if (!Number.isFinite(start)) return p.key;
  const f = new Intl.DateTimeFormat(fr ? "fr-FR" : "en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const y = new Intl.DateTimeFormat(fr ? "fr-FR" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return `${f.format(start)} – ${y.format(start + 6 * 86_400_000)}`;
}

/** "$1.50" / "1,50 $": money as the rider sees it (cents always, a pay line is small). */
export function usd(n: number | null | undefined, fr: boolean): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  return new Intl.NumberFormat(fr ? "fr-FR" : "en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
}

/** A rate typed in a box: "" = none (null), else 0 to 100 with at most two decimals, else the problem. */
export function rateInput(raw: string, fr: boolean, allowEmpty = true): { value: number | null; problem: string | null } {
  const s = raw.trim().replace(",", ".");
  if (s === "") return allowEmpty ? { value: null, problem: null } : { value: null, problem: fr ? "Saisissez un montant." : "Enter an amount." };
  const n = Number(s);
  if (!/^\d+(\.\d+)?$/.test(s) || !Number.isFinite(n) || n < 0 || n > 100) return { value: null, problem: fr ? "Un montant de 0 à 100." : "An amount from 0 to 100." };
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return { value: null, problem: fr ? "Deux décimales au maximum." : "At most two decimals." };
  return { value: Math.round(n * 100) / 100, problem: null };
}

/** What a rate box shows for a stored rate: always two decimals ("0.50", "1.00"); empty when there is none. */
export const rateText = (n: number | null | undefined): string => (typeof n === "number" && Number.isFinite(n) ? n.toFixed(2) : "");

/** What a rate box shows for a rate held as a setting's text ("0.5" -> "0.50"); empty when unset or not a number. */
export const rateSettingText = (raw: string | null | undefined): string => {
  const s = (raw ?? "").trim();
  return s === "" ? "" : rateText(Number(s));
};

/** Do two box texts hold the same rate? ("0.5" and "0.50" do; both empty do.) A text that is not a number only equals itself. */
export function sameRate(a: string, b: string): boolean {
  const x = a.trim().replace(",", ".");
  const y = b.trim().replace(",", ".");
  if (x === "" || y === "") return x === y;
  const nx = Number(x);
  const ny = Number(y);
  return Number.isFinite(nx) && Number.isFinite(ny) ? Math.abs(nx - ny) < 1e-9 : x === y;
}

/** The leg kinds a pay line can carry, in both languages. */
const LEG: Record<string, L> = {
  pickup: { en: "Pickup", fr: "Collecte" },
  delivery: { en: "Delivery", fr: "Livraison" },
  express: { en: "Express", fr: "Express" },
  return_pickup: { en: "Return pickup", fr: "Collecte de retour" },
  return_to_seller: { en: "Return to seller", fr: "Retour au vendeur" },
  replacement_delivery: { en: "Replacement delivery", fr: "Livraison de remplacement" },
};
export const payLegLabel = (k: string, fr: boolean): string => (LEG[k] ? pick(LEG[k], fr) : k.replace(/_/g, " "));

/** Merge a next page of lines into the ones already shown (no repeat). */
export function mergeLines(cur: PayLine[], more: PayLine[]): PayLine[] {
  const seen = new Set(cur.map((l) => l.id));
  return [...cur, ...more.filter((l) => !seen.has(l.id))];
}

/** The reason a void needs: at least 3 characters (the server checks again). */
export const voidReasonOk = (s: string): boolean => s.trim().length >= 3;
/** The reference a payment needs: at least 2 characters. */
export const payRefOk = (s: string): boolean => s.trim().length >= 2;

const PAYOUT: Record<PayoutStatus, L> = {
  requested: { en: "Starting…", fr: "Démarrage…" },
  sending: { en: "Sending…", fr: "Envoi en cours…" },
  paid: { en: "Paid by mobile money", fr: "Payé par mobile money" },
  failed: { en: "Failed", fr: "Échec" },
};
export const payoutStatusLabel = (s: string, fr: boolean): string => (PAYOUT[s as PayoutStatus] ? pick(PAYOUT[s as PayoutStatus], fr) : s);
export const payoutStatusVariant = (s: string): "warning" | "info" | "success" | "danger" | "default" => (s === "paid" ? "success" : s === "failed" ? "danger" : s === "sending" || s === "requested" ? "info" : "default");

/** An adjustment line: a reversed delivery taken back from pay that was already paid. */
export const isAdjustment = (l: { adjustsId?: string | null }): boolean => !!l.adjustsId;

/** The reason of an adjustment or a void in the reader's language (the server writes English; "Delivery not received (dispute X)" has a French). */
export function reasonLabel(reason: string | null | undefined, fr: boolean): string {
  const r = (reason ?? "").trim();
  const m = /^Delivery not received \(dispute (\S+)\)$/.exec(r);
  if (m) return fr ? `Livraison non reçue (litige ${m[1]})` : r;
  return r;
}

/** A DRC mobile number as the API stores it (`+243` and nine digits starting with 8 or 9), or null: the same rule as the server's. */
export function normalizeDrcPhone(raw: string): string | null {
  if (!/^[\d\s+().-]{6,24}$/.test(raw.trim())) return null;
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("243")) d = d.slice(3);
  else if (d.startsWith("0")) d = d.slice(1);
  return /^[89]\d{8}$/.test(d) ? `+243${d}` : null;
}

/** Why a payout cannot be started for a rider, in the reader's language (null = it can). */
export function payoutBlock(row: { approvedUsd: number; hasPayoutAccount?: boolean }, mm: { connected: boolean; reason: string | null } | undefined, fr: boolean): string | null {
  if (mm && !mm.connected) return fr ? "pawaPay n'est pas connecté. Payez à la main et marquez les lignes comme payées." : (mm.reason ?? "pawaPay is not connected. Pay by hand and mark the lines paid.");
  if (!row.hasPayoutAccount) return fr ? "Ce livreur n'a pas de numéro de versement : ajoutez-en un." : "This rider has no payout number: add one.";
  if (!(row.approvedUsd > 0)) return fr ? "Aucune ligne approuvée à payer." : "No approved lines to pay.";
  return null;
}
