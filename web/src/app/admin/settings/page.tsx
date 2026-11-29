"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { NoticeBar } from "@/components/admin/notice-bar";
import { useLocale } from "@/context/locale-context";
import { useRealtime } from "@/context/realtime-context";
import { useMarket } from "@/context/market-context";
import { useToast } from "@/context/toast-context";
import { adminBreadcrumb } from "@/lib/admin-i18n";
import { RiderIncentivesCard } from "@/components/rider-pay/rider-incentives-card";
import { PlansEditor } from "@/components/admin/plans-editor";
import { SellerPortalDefaults } from "@/components/admin/seller-portal-access";
import { TranslationsStatusPanel } from "@/components/admin/translations-status-panel";
import { errMsg } from "@/lib/admin-live";
import { socketClient } from "@/lib/realtime/socket-client";
import { errMessage } from "@/lib/seller-labels";
import { DELIVERY_MODEL_FIELDS, DELIVERY_MODEL_TITLE, rangeProblem } from "@/lib/delivery-settings";

type Values = Record<string, string>;

interface TextField {
  key: string;
  kind: "text";
  label: string;
  labelFr: string;
  hint: string;
  hintFr: string;
  inputMode?: "decimal" | "numeric" | "text";
  /** Client-side range check (the server checks again and its message is shown). */
  range?: { min: number; max: number; integer?: boolean };
}
interface ToggleField {
  key: string;
  kind: "toggle";
  label: string;
  labelFr: string;
  hint: string;
  hintFr: string;
  /** What the server does while the setting was never stored: on (the toggle then shows On instead of "Not set"). */
  defaultOn?: boolean;
}
interface ChoiceField {
  key: string;
  kind: "choice";
  label: string;
  labelFr: string;
  hint: string;
  hintFr: string;
  options: { value: string; label: string; labelFr: string }[];
}
type Field = TextField | ToggleField | ChoiceField;

const GROUPS: { title: string; titleFr: string; fields: Field[] }[] = [
  {
    title: "Wallet",
    titleFr: "Portefeuille",
    fields: [
      {
        key: "walletEnabled",
        kind: "toggle",
        defaultOn: true,
        label: "Customer wallet",
        labelFr: "Portefeuille client",
        hint: "On: customers can top up, pay with and be refunded to their wallet. Off: the wallet page, top-up, pay-with-wallet and wallet refund choice disappear from the app and the shop, and the server refuses them. Refunds of orders not paid by wallet go back to the original payment method; orders paid by wallet still refund to the wallet. Balances are untouched and come back when you switch it on again.",
        hintFr: "Activé : les clients peuvent recharger leur portefeuille, payer avec et y être remboursés. Désactivé : la page portefeuille, la recharge, le paiement par portefeuille et le choix de remboursement sur le portefeuille disparaissent de l'application et de la boutique, et le serveur les refuse. Les remboursements des commandes non payées par portefeuille retournent au moyen de paiement d'origine ; les commandes payées par portefeuille sont toujours remboursées sur le portefeuille. Les soldes ne changent pas et reviennent quand vous réactivez la fonction.",
      },
    ],
  },
  {
    title: "Pricing and commission",
    titleFr: "Prix et commission",
    fields: [
      { key: "fxRate", kind: "text", label: "FX rate (1 USD = ? CDF)", labelFr: "Taux de change (1 USD = ? CDF)", hint: "Used to show prices in CDF. Shoppers see it immediately.", hintFr: "Sert à afficher les prix en CDF. Visible immédiatement.", inputMode: "decimal" },
      { key: "commissionPct", kind: "text", label: "Seller commission (%) — default", labelFr: "Commission vendeur (%) — par défaut", hint: "Between 0 and 60. The default rate: a category can set its own (Categories). Applies to new orders; past orders keep the rate stored when they were placed.", hintFr: "Entre 0 et 60. Le taux par défaut : une catégorie peut avoir le sien (Catégories). S'applique aux nouvelles commandes ; les commandes passées gardent le taux enregistré à leur création.", inputMode: "decimal" },
    ],
  },
  {
    title: "VAT and delivery fee",
    titleFr: "TVA et frais de livraison",
    fields: [
      { key: "vatEnabled", kind: "toggle", label: "Charge VAT", labelFr: "Facturer la TVA", hint: "On: VAT is added on top of item prices at checkout and shown to the customer as one \"VAT\" line. Off: no VAT is charged or shown. It is never part of seller earnings, payouts or commission.", hintFr: "Activé : la TVA s'ajoute aux prix des articles à la commande et s'affiche pour le client sur une seule ligne « TVA ». Désactivé : aucune TVA n'est facturée ni affichée. Elle ne fait jamais partie des gains, versements ou commissions des vendeurs." },
      { key: "vatPct", kind: "text", label: "Default VAT (%)", labelFr: "TVA par défaut (%)", hint: "Between 0 and 50. The rate of every category without its own (Categories). Each order line keeps the rate it was placed with.", hintFr: "Entre 0 et 50. Le taux de chaque catégorie sans taux propre (Catégories). Chaque ligne de commande garde le taux de sa création.", inputMode: "decimal", range: { min: 0, max: 50 } },
      {
        key: "deliveryFeePaidBy",
        kind: "choice",
        label: "Delivery fee paid by",
        labelFr: "Frais de livraison payés par",
        hint: "Customer: the fee is on the customer's total (today). Seller: the customer pays goods and VAT only, and the fee is deducted from the seller's payout (Finance shows a \"Delivery fee\" per order). Applies to new orders.",
        hintFr: "Client : les frais sont dans le total du client (actuel). Vendeur : le client ne paie que les articles et la TVA, et les frais sont déduits du versement du vendeur (Finance affiche des « Frais de livraison » par commande). S'applique aux nouvelles commandes.",
        options: [
          { value: "customer", label: "Customer", labelFr: "Client" },
          { value: "seller", label: "Seller", labelFr: "Vendeur" },
        ],
      },
      { key: "showPlatformFee", kind: "toggle", label: "Show the platform fee line to customers", labelFr: "Afficher la ligne des frais de la plateforme aux clients", hint: "Applies when the customer pays the fee. Off: the fee is still charged, but it is folded into the Total (\"incl. delivery\") instead of its own line.", hintFr: "S'applique quand le client paie les frais. Désactivé : les frais sont toujours facturés, mais intégrés au Total (« livraison incluse ») au lieu d'avoir leur propre ligne." },
    ],
  },
  {
    title: "Payouts",
    titleFr: "Versements",
    fields: [
      { key: "minPayoutUsd", kind: "text", label: "Minimum payout (USD)", labelFr: "Versement minimum (USD)", hint: "Sellers cannot request less.", hintFr: "Les vendeurs ne peuvent pas demander moins.", inputMode: "decimal" },
      { key: "payoutClearanceHours", kind: "text", label: "Clearance hours", labelFr: "Heures de compensation", hint: "Whole hours (0 to 720) before earnings become withdrawable.", hintFr: "Heures entières (0 à 720) avant que les gains soient retirables.", inputMode: "numeric" },
    ],
  },
  {
    title: "Delivery fee",
    titleFr: "Frais de livraison",
    fields: [
      { key: "deliveryBaseUsd", kind: "text", label: "Base fee (USD)", labelFr: "Frais de base (USD)", hint: "0 to 100. Charged on every delivery.", hintFr: "0 à 100. Facturés sur chaque livraison.", inputMode: "decimal", range: { min: 0, max: 100 } },
      { key: "deliveryPerKmUsd", kind: "text", label: "Fee per km (USD)", labelFr: "Frais par km (USD)", hint: "0 to 50. Distance from the destination warehouse to the customer's pin.", hintFr: "0 à 50. Distance entre l'entrepôt de destination et le point du client.", inputMode: "decimal", range: { min: 0, max: 50 } },
      { key: "deliveryMaxUsd", kind: "text", label: "Cap on base + distance (USD)", labelFr: "Plafond base + distance (USD)", hint: "0 to 500. The distance part never goes above this.", hintFr: "0 à 500. La part distance ne dépasse jamais ce montant.", inputMode: "decimal", range: { min: 0, max: 500 } },
      { key: "deliveryTransferUsd", kind: "text", label: "Transfer fee between warehouses (USD)", labelFr: "Frais de transfert entre entrepôts (USD)", hint: "0 to 100. Added when a parcel travels from its origin to the destination warehouse.", hintFr: "0 à 100. Ajoutés quand un colis voyage de l'entrepôt d'origine à l'entrepôt de destination.", inputMode: "decimal", range: { min: 0, max: 100 } },
      { key: "requirePinnedAddress", kind: "toggle", label: "Require a map pin on delivery addresses", labelFr: "Exiger un point sur la carte pour les adresses", hint: "On: checkout refuses an address without a pin (Pin your delivery address on the map).", hintFr: "Activé : le paiement refuse une adresse sans point sur la carte." },
      { key: "requireSellerPickupPin", kind: "toggle", label: "Require a pickup pin to list products", labelFr: "Exiger un point de collecte pour publier", hint: "On: a seller cannot list a new product until the store has a pickup pin.", hintFr: "Activé : un vendeur ne peut publier un produit qu'après avoir placé son point de collecte." },
    ],
  },
  {
    title: "Returns and sellers",
    titleFr: "Retours et vendeurs",
    fields: [
      { key: "returnWindowDays", kind: "text", label: "Return window (days)", labelFr: "Délai de retour (jours)", hint: "Whole days 0 to 90 after delivery. 0 closes returns.", hintFr: "Jours entiers de 0 à 90 après la livraison. 0 ferme les retours.", inputMode: "numeric", range: { min: 0, max: 90, integer: true } },
      { key: "sellerResponseHours", kind: "text", label: "Support response time (hours)", labelFr: "Délai de réponse du support (heures)", hint: "0.001 to 720. How long KOMORIKO support has to decide a return, dispute, replacement or exchange. After it, support is alerted once; the customer and the seller are not told.", hintFr: "0,001 à 720. Temps dont dispose le support KOMORIKO pour décider d'un retour, d'un litige, d'un remplacement ou d'un échange. Passé ce délai, le support est alerté une fois ; le client et le vendeur ne sont pas prévenus.", inputMode: "decimal", range: { min: 0.001, max: 720 } },
      { key: "seller2faRequired", kind: "toggle", label: "Require two-factor authentication for store owners", labelFr: "Exiger l'authentification à deux facteurs pour les propriétaires", hint: "On: store owners without 2FA can only open Settings > Security until they turn it on.", hintFr: "Activé : un propriétaire sans 2FA ne peut ouvrir que Paramètres > Sécurité tant qu'il ne l'a pas activée." },
    ],
  },
  {
    title: "Checkout and delivery",
    titleFr: "Paiement et livraison",
    fields: [
      { key: "requireDeliveryCode", kind: "toggle", label: "Require customer delivery code", labelFr: "Exiger le code de livraison client", hint: "Riders must enter the customer's 4-digit code to complete a delivery.", hintFr: "Les livreurs doivent saisir le code à 4 chiffres du client." },
      { key: "requireVerifiedForCheckout", kind: "toggle", label: "Require a verified phone or email to check out", labelFr: "Exiger un téléphone ou e-mail vérifié pour commander", hint: "On: orders and wallet top-ups need a verified phone or email. Turn it off until SMTP or SMS verification is configured, or customers cannot verify and cannot check out.", hintFr: "Activé : commandes et recharges exigent un téléphone ou e-mail vérifié. Désactivez tant que l'e-mail (SMTP) ou le SMS n'est pas configuré, sinon les clients ne peuvent ni vérifier ni commander." },
      { key: "hubAddress", kind: "text", label: "Hub address", labelFr: "Adresse du hub", hint: "Where parcels are brought (shown to sellers/riders).", hintFr: "Où les colis sont déposés (affiché aux vendeurs/livreurs).", inputMode: "text" },
    ],
  },
  {
    title: DELIVERY_MODEL_TITLE.en,
    titleFr: DELIVERY_MODEL_TITLE.fr,
    fields: DELIVERY_MODEL_FIELDS,
  },
  {
    title: "Catalogue",
    titleFr: "Catalogue",
    fields: [
      { key: "productModeration", kind: "toggle", label: "Moderate new seller products", labelFr: "Modérer les nouveaux produits vendeurs", hint: "On: new listings wait for approval. Off: they go live at once.", hintFr: "Activé : les nouvelles annonces attendent une approbation. Désactivé : publication immédiate." },
    ],
  },
  {
    title: "Staff security",
    titleFr: "Sécurité du personnel",
    fields: [
      { key: "requireStaffTwoFactor", kind: "toggle", label: "Require two-factor authentication for staff", labelFr: "Exiger l'authentification à deux facteurs pour le personnel", hint: "On: an admin without 2FA can sign in but can only open My account until they set it up. Only the super admin can change this, and only once their own 2FA is on.", hintFr: "Activé : un admin sans 2FA peut se connecter mais ne peut ouvrir que Mon compte tant qu'il ne l'a pas configurée. Seul le super admin peut le modifier, et seulement une fois sa propre 2FA activée." },
    ],
  },
  {
    title: "Fraud rules",
    titleFr: "Règles de fraude",
    fields: [
      { key: "fraudFailedPayments24h", kind: "text", label: "Failed payments in 24 hours", labelFr: "Paiements échoués en 24 heures", hint: "2 to 100. At or above this, one alert per customer per day.", hintFr: "2 à 100. À partir de ce nombre, une alerte par client et par jour.", inputMode: "numeric", range: { min: 2, max: 100, integer: true } },
      { key: "fraudNewAccountOrders24h", kind: "text", label: "Orders in 24 hours from a new account", labelFr: "Commandes en 24 heures d'un compte récent", hint: "2 to 100. Applies to accounts younger than the number of days below.", hintFr: "2 à 100. Concerne les comptes plus récents que le nombre de jours ci-dessous.", inputMode: "numeric", range: { min: 2, max: 100, integer: true } },
      { key: "fraudNewAccountDays", kind: "text", label: "A new account is younger than (days)", labelFr: "Un compte est récent s'il a moins de (jours)", hint: "1 to 90.", hintFr: "1 à 90.", inputMode: "numeric", range: { min: 1, max: 90, integer: true } },
      { key: "fraudSharedAccounts", kind: "text", label: "Accounts sharing a phone or device", labelFr: "Comptes partageant un téléphone ou un appareil", hint: "2 to 50. The same phone number or the same device on this many customer accounts.", hintFr: "2 à 50. Le même numéro ou le même appareil sur ce nombre de comptes clients.", inputMode: "numeric", range: { min: 2, max: 50, integer: true } },
      { key: "fraudReturnRatePct", kind: "text", label: "Return / refund rate over 30 days (%)", labelFr: "Taux de retours / remboursements sur 30 jours (%)", hint: "1 to 100. Share of the last 30 days' orders that were returned, disputed or refunded.", hintFr: "1 à 100. Part des commandes des 30 derniers jours retournées, contestées ou remboursées.", inputMode: "numeric", range: { min: 1, max: 100, integer: true } },
      { key: "fraudReturnMinOrders", kind: "text", label: "Fewest orders before the return rate counts", labelFr: "Minimum de commandes avant de juger le taux de retours", hint: "1 to 100. Below this many orders in 30 days the rate is not judged.", hintFr: "1 à 100. En dessous de ce nombre de commandes sur 30 jours, le taux n'est pas jugé.", inputMode: "numeric", range: { min: 1, max: 100, integer: true } },
      { key: "fraudAddressChanges24h", kind: "text", label: "Address changes in 24 hours before delivery", labelFr: "Changements d'adresse en 24 heures avant livraison", hint: "2 to 100. Counted only while one of the customer's orders is still on its way.", hintFr: "2 à 100. Comptés seulement tant qu'une commande du client est encore en route.", inputMode: "numeric", range: { min: 2, max: 100, integer: true } },
    ],
  },
  {
    title: "Help and contact (customer app)",
    titleFr: "Aide et contact (application client)",
    fields: [
      { key: "supportPhone", kind: "text", label: "Support phone", labelFr: "Téléphone du support", hint: "Shown in the app's Help screen as a Call us row. Leave empty to hide it.", hintFr: "Affiché dans l'écran Aide de l'application (ligne « Nous appeler »). Laissez vide pour le masquer.", inputMode: "text" },
      { key: "supportEmail", kind: "text", label: "Support e-mail", labelFr: "E-mail du support", hint: "Shown in Help as a Send an e-mail row. Leave empty to hide it.", hintFr: "Affiché dans Aide (ligne « Envoyer un e-mail »). Laissez vide pour le masquer.", inputMode: "text" },
      { key: "supportWhatsapp", kind: "text", label: "WhatsApp number", labelFr: "Numéro WhatsApp", hint: "With the country code, e.g. +243 970 000 000. Help opens a WhatsApp chat with it. Leave empty to hide it.", hintFr: "Avec l'indicatif du pays, ex. +243 970 000 000. Aide ouvre une discussion WhatsApp. Laissez vide pour le masquer.", inputMode: "text" },
    ],
  },
];

export default function AdminSettingsPage() {
  const { t, locale } = useLocale();
  const fr = locale === "fr";
  const rt = useRealtime();
  const { profileId, setProfileId } = useMarket();
  const { toast } = useToast();
  const [saved, setSaved] = useState<Values>({});
  const [draft, setDraft] = useState<Values>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const load = useCallback(async () => {
    try {
      const all = await socketClient.request<Values>("settings:get");
      setSaved(all);
      setDraft(all);
      setLoadError(null);
      setLoaded(true);
    } catch (e) {
      setLoadError(errMsg(e));
    }
  }, []);

  useEffect(() => {
    if (rt.status === "connected") void load();
  }, [rt.status, load]);

  // Another admin (or a sweep) changed a setting: take the new values, but never overwrite what is being typed.
  const savedRef = useRef(saved);
  savedRef.current = saved;
  useEffect(() => {
    if (rt.status !== "connected") return;
    const sock = socketClient.current;
    const onUpdate = (all: Values) => {
      if (!all || typeof all !== "object") return;
      const before = savedRef.current;
      setSaved(all);
      setDraft((d) => {
        const next = { ...d };
        for (const k of Object.keys(all)) if ((d[k] ?? "") === (before[k] ?? "")) next[k] = all[k];
        return next;
      });
    };
    sock?.on("settings:updated", onUpdate);
    return () => {
      sock?.off("settings:updated", onUpdate);
    };
  }, [rt.status]);

  const dirty = (key: string) => (draft[key] ?? "") !== (saved[key] ?? "");
  const eff = (f: ToggleField) => draft[f.key] ?? (f.defaultOn ? "true" : undefined);

  async function saveKey(key: string): Promise<boolean> {
    setSavingKey(key);
    setErrors((e) => {
      const n = { ...e };
      delete n[key];
      return n;
    });
    const field = GROUPS.flatMap((g) => g.fields).find((f) => f.key === key);
    if (field?.kind === "text" && field.range) {
      const problem = rangeProblem(field.range, draftRef.current[key] ?? "", fr);
      if (problem) {
        setErrors((er) => ({ ...er, [key]: problem }));
        setSavingKey(null);
        return false;
      }
    }
    try {
      const all = await socketClient.request<Values>("settings:set", { key, value: draftRef.current[key] ?? "" });
      setSaved(all);
      setDraft((d) => ({ ...d, [key]: all[key] ?? d[key] }));
      return true;
    } catch (e) {
      setErrors((er) => ({ ...er, [key]: errMessage(e) }));
      return false;
    } finally {
      setSavingKey(null);
    }
  }

  async function saveOne(key: string) {
    if (await saveKey(key)) toast(fr ? "Paramètre enregistré" : "Setting saved", "success");
  }

  async function saveAll() {
    const keys = GROUPS.flatMap((g) => g.fields.map((f) => f.key)).filter(dirty);
    if (keys.length === 0) {
      toast(fr ? "Aucune modification" : "Nothing to save", "info");
      return;
    }
    let ok = 0;
    for (const k of keys) {
      if (await saveKey(k)) ok += 1;
    }
    const failed = keys.length - ok;
    if (failed === 0) toast(fr ? `${ok} paramètre(s) enregistré(s)` : `${ok} setting(s) saved`, "success");
    else toast(fr ? `${ok} enregistré(s), ${failed} en erreur — voir les champs` : `${ok} saved, ${failed} failed — see the fields`, "error");
  }

  const anyDirty = GROUPS.some((g) => g.fields.some((f) => dirty(f.key)));
  // Express fees, days and distance only matter while express delivery is on.
  const expressOn = String(saved.expressDeliveryEnabled ?? "") === "true";

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("settings")}
        subtitle={fr ? "Valeurs réelles du serveur — chaque champ s'enregistre seul" : "Live server values — every field saves on its own"}
        breadcrumbs={[adminBreadcrumb(locale), { label: t("settings") }]}
      />

      {loadError && <NoticeBar tone="warn">{loadError}</NoticeBar>}
      {!loaded && !loadError && <p className="text-sm text-slate-400">{fr ? "Chargement…" : "Loading…"}</p>}

      {loaded && (
        <>
          {GROUPS.map((g) => (
            <div key={g.title} className="card-premium space-y-4 p-6">
              <h3 className="font-semibold">{fr ? g.titleFr : g.title}</h3>
              <div className="grid gap-5 lg:grid-cols-2">
                {g.fields.filter((f) => !((f as { express?: boolean }).express && !expressOn)).map((f) => {
                  const err = errors[f.key];
                  const busy = savingKey === f.key;
                  return (
                    <div key={f.key} className="space-y-1.5">
                      <label className="text-sm font-medium text-slate-800">{fr ? f.labelFr : f.label}</label>
                      {f.kind === "choice" ? (
                        <div className="flex gap-2">
                          <select
                            className="input-premium w-full px-4 py-2 text-sm"
                            aria-label={fr ? f.labelFr : f.label}
                            value={draft[f.key] ?? f.options[0].value}
                            onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                          >
                            {f.options.map((o) => (
                              <option key={o.value} value={o.value}>{fr ? o.labelFr : o.label}</option>
                            ))}
                          </select>
                          <Button size="sm" variant="secondary" disabled={!dirty(f.key) || busy} onClick={() => saveOne(f.key)}>
                            {busy ? "…" : fr ? "Enregistrer" : "Save"}
                          </Button>
                        </div>
                      ) : f.kind === "toggle" ? (
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={eff(f) === "true"}
                            onClick={() => setDraft((d) => ({ ...d, [f.key]: (d[f.key] ?? (f.defaultOn ? "true" : undefined)) === "true" ? "false" : "true" }))}
                            className={`relative h-6 w-11 rounded-full transition-colors ${eff(f) === "true" ? "bg-emerald-500" : "bg-slate-300"}`}
                          >
                            <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${eff(f) === "true" ? "left-[22px]" : "left-0.5"}`} />
                          </button>
                          <span className="text-sm text-slate-600">
                            {eff(f) === "true" ? (fr ? "Activé" : "On") : eff(f) === "false" ? (fr ? "Désactivé" : "Off") : fr ? "Non défini (défaut serveur)" : "Not set (server default)"}
                          </span>
                          <Button size="sm" variant="secondary" disabled={!dirty(f.key) || busy} onClick={() => saveOne(f.key)}>
                            {busy ? "…" : fr ? "Enregistrer" : "Save"}
                          </Button>
                        </div>
                      ) : (
                        <div className="flex gap-2">
                          <input
                            className="input-premium w-full px-4 py-2 text-sm"
                            inputMode={f.inputMode}
                            value={draft[f.key] ?? ""}
                            placeholder={fr ? "Non défini (défaut serveur)" : "Not set (server default)"}
                            onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                          />
                          <Button size="sm" variant="secondary" disabled={!dirty(f.key) || busy} onClick={() => saveOne(f.key)}>
                            {busy ? "…" : fr ? "Enregistrer" : "Save"}
                          </Button>
                        </div>
                      )}
                      <p className="text-xs text-slate-400">{fr ? f.hintFr : f.hint}</p>
                      {err && (
                        <p className="text-xs font-medium text-red-600" role="alert">
                          {err}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          <RiderIncentivesCard />

          <div className="card-premium space-y-3 p-6">
            <h3 className="font-semibold">{fr ? "Portail vendeur : sections après-vente" : "Seller portal: after-sale sections"}</h3>
            <SellerPortalDefaults />
          </div>

          <div className="card-premium space-y-3 p-6">
            <h3 className="font-semibold">{fr ? "Formules d'abonnement vendeur" : "Seller subscription plans"}</h3>
            <PlansEditor saved={saved.sellerPlans} onSaved={(all) => { setSaved(all); setDraft((d) => ({ ...d, sellerPlans: all.sellerPlans ?? d.sellerPlans })); }} />
          </div>

          <TranslationsStatusPanel />

          <div className="card-premium space-y-3 p-6">
            <h3 className="font-semibold">{fr ? "Profil de marché (cet appareil uniquement)" : "Market profile (this browser only)"}</h3>
            <p className="text-xs text-slate-400">
              {fr ? "Change l'affichage dans ce navigateur ; n'est pas enregistré sur le serveur." : "Changes how this browser displays prices; not saved on the server."}
            </p>
            <select className="input-premium w-full max-w-xs px-4 py-2 text-sm" value={profileId} onChange={(e) => setProfileId(e.target.value as "france" | "drc")}>
              <option value="france">France</option>
              <option value="drc">{fr ? "RDC" : "DRC"}</option>
            </select>
          </div>

          <div className="flex items-center gap-3">
            <Button onClick={saveAll} disabled={!anyDirty || savingKey !== null}>
              {fr ? "Enregistrer toutes les modifications" : "Save all changes"}
            </Button>
            {!anyDirty && <span className="text-sm text-slate-400">{fr ? "Tout est enregistré" : "Everything is saved"}</span>}
          </div>
        </>
      )}
    </div>
  );
}
