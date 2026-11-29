"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/context/locale-context";
import { useRealtime } from "@/context/realtime-context";
import { useToast } from "@/context/toast-context";
import { errMsg } from "@/lib/admin-live";
import { socketClient } from "@/lib/realtime/socket-client";
import { rateInput, rateSettingText, rateText, sameRate, type HubRates } from "@/lib/rider-pay";

type Values = Record<string, string>;

/**
 * "Rider incentives": the switch, the two per-parcel rates (USD per parcel picked up / handed over), and each warehouse's own
 * rates (empty = the platform rate). Off by default. The super admin and finance change them; the server checks again and audits.
 * Used on the admin Settings page and on the rider pay page.
 */
export function RiderIncentivesCard() {
  const { locale } = useLocale();
  const fr = locale === "fr";
  const rt = useRealtime();
  const { toast } = useToast();
  const connected = rt.status === "connected";
  const [saved, setSaved] = useState<Values>({});
  const [draft, setDraft] = useState<{ pickup: string; delivery: string }>({ pickup: "", delivery: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hubs, setHubs] = useState<HubRates | null>(null);
  const [hubDraft, setHubDraft] = useState<Record<string, { pickup: string; delivery: string }>>({});

  const take = useCallback((all: Values) => {
    setSaved(all);
    setDraft({ pickup: rateSettingText(all.riderRatePickupUsd), delivery: rateSettingText(all.riderRateDeliveryUsd) });
  }, []);

  const loadHubs = useCallback(async () => {
    try {
      const res = await socketClient.request<HubRates>("riderPay:hubRates");
      setHubs(res);
      setHubDraft(Object.fromEntries(res.hubs.map((h) => [h.hubId, { pickup: rateText(h.ratePickupUsd), delivery: rateText(h.rateDeliveryUsd) }])));
    } catch (e) {
      setLoadError(errMsg(e));
    }
  }, []);

  useEffect(() => {
    if (!connected) return;
    let alive = true;
    socketClient
      .request<Values>("settings:get")
      .then((all) => {
        if (!alive) return;
        take(all);
        setLoaded(true);
      })
      .catch((e) => alive && setLoadError(errMsg(e)));
    void loadHubs();
    return () => {
      alive = false;
    };
  }, [connected, take, loadHubs]);

  // Another admin changed a rate or the switch: follow it, but never overwrite what is being typed.
  useEffect(() => {
    if (!connected) return;
    const sock = socketClient.current;
    const onUpdate = (all: Values) => {
      if (!all || typeof all !== "object") return;
      setSaved((before) => {
        setDraft((d) => ({
          pickup: sameRate(d.pickup, rateSettingText(before.riderRatePickupUsd)) ? rateSettingText(all.riderRatePickupUsd) : d.pickup,
          delivery: sameRate(d.delivery, rateSettingText(before.riderRateDeliveryUsd)) ? rateSettingText(all.riderRateDeliveryUsd) : d.delivery,
        }));
        return all;
      });
      void loadHubs();
    };
    sock?.on("settings:updated", onUpdate);
    return () => {
      sock?.off("settings:updated", onUpdate);
    };
  }, [connected, loadHubs]);

  const on = saved.riderIncentivesEnabled === "true";

  async function set(key: string, value: string, okText: string) {
    setBusy(key);
    setErrors((e) => ({ ...e, [key]: "" }));
    try {
      take(await socketClient.request<Values>("settings:set", { key, value }));
      toast(okText, "success");
    } catch (e) {
      setErrors((er) => ({ ...er, [key]: errMsg(e) }));
      toast(errMsg(e), "error");
    } finally {
      setBusy(null);
    }
  }

  async function saveRate(which: "pickup" | "delivery") {
    const key = which === "pickup" ? "riderRatePickupUsd" : "riderRateDeliveryUsd";
    const r = rateInput(draft[which], fr, false);
    if (r.problem) {
      setErrors((e) => ({ ...e, [key]: r.problem as string }));
      return;
    }
    await set(key, String(r.value), fr ? "Tarif enregistré" : "Rate saved");
  }

  async function saveHub(hubId: string) {
    const d = hubDraft[hubId];
    const pickup = rateInput(d.pickup, fr);
    const delivery = rateInput(d.delivery, fr);
    const problem = pickup.problem ?? delivery.problem;
    if (problem) {
      setErrors((e) => ({ ...e, [`hub:${hubId}`]: problem }));
      return;
    }
    setBusy(`hub:${hubId}`);
    setErrors((e) => ({ ...e, [`hub:${hubId}`]: "" }));
    try {
      const res = await socketClient.request<HubRates>("riderPay:setHubRate", { hubId, ratePickupUsd: pickup.value, rateDeliveryUsd: delivery.value });
      setHubs(res);
      setHubDraft(Object.fromEntries(res.hubs.map((h) => [h.hubId, { pickup: rateText(h.ratePickupUsd), delivery: rateText(h.rateDeliveryUsd) }])));
      toast(fr ? "Tarifs de l'entrepôt enregistrés" : "Warehouse rates saved", "success");
    } catch (e) {
      setErrors((er) => ({ ...er, [`hub:${hubId}`]: errMsg(e) }));
      toast(errMsg(e), "error");
    } finally {
      setBusy(null);
    }
  }

  const input = "input-premium w-28 px-3 py-2 text-sm";

  return (
    <div className="card-premium space-y-5 p-6" data-testid="rider-incentives">
      <div>
        <h3 className="font-semibold">{fr ? "Primes des livreurs" : "Rider incentives"}</h3>
        <p className="mt-1 text-xs text-slate-500">
          {fr
            ? "Une prime par colis (une étiquette de carton ; un trajet sans étiquette compte 1) : à la collecte, quand l'entrepôt scanne le colis à l'arrivée ; à la livraison, quand le code du client est saisi. Les tentatives échouées et les transferts ne rapportent rien. Le salaire reste : la prime s'y ajoute."
            : "A bonus per parcel (a box label; a leg with no label counts 1): for a pickup, when the warehouse scans the parcel in; for a delivery, when the customer's code is entered. Failed attempts and transfers earn nothing. The salary stays: the bonus comes on top."}
        </p>
      </div>
      {loadError && <p role="alert" className="text-sm text-red-700">{loadError}</p>}
      {!loaded && !loadError && <p className="text-sm text-slate-400">{fr ? "Chargement…" : "Loading…"}</p>}
      {loaded && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={on}
              aria-label={fr ? "Primes des livreurs" : "Rider incentives"}
              disabled={busy === "riderIncentivesEnabled"}
              onClick={() => void set("riderIncentivesEnabled", on ? "false" : "true", on ? (fr ? "Primes désactivées" : "Incentives switched off") : fr ? "Primes activées" : "Incentives switched on")}
              className={`relative h-6 w-11 rounded-full transition-colors ${on ? "bg-emerald-500" : "bg-slate-300"}`}
            >
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[22px]" : "left-0.5"}`} />
            </button>
            <span className="text-sm text-slate-600">{on ? (fr ? "Activées" : "On") : fr ? "Désactivées (rien n'est crédité)" : "Off (nothing is credited)"}</span>
          </div>
          {errors.riderIncentivesEnabled && <p className="text-xs font-medium text-red-600" role="alert">{errors.riderIncentivesEnabled}</p>}

          <div className="grid gap-5 sm:grid-cols-2">
            {(["pickup", "delivery"] as const).map((w) => {
              const key = w === "pickup" ? "riderRatePickupUsd" : "riderRateDeliveryUsd";
              return (
                <div key={w} className="space-y-1.5">
                  <label className="text-sm font-medium text-slate-800" htmlFor={`rate-${w}`}>
                    {w === "pickup" ? (fr ? "Par colis collecté (USD)" : "Per parcel picked up (USD)") : fr ? "Par colis livré (USD)" : "Per parcel delivered (USD)"}
                  </label>
                  <div className="flex gap-2">
                    <input id={`rate-${w}`} className={input} inputMode="decimal" value={draft[w]} placeholder="0.00" onChange={(e) => setDraft((d) => ({ ...d, [w]: e.target.value }))} />
                    <Button size="sm" variant="secondary" disabled={busy === key || sameRate(draft[w], rateSettingText(saved[key]))} onClick={() => void saveRate(w)}>
                      {busy === key ? "…" : fr ? "Enregistrer" : "Save"}
                    </Button>
                  </div>
                  <p className="text-xs text-slate-400">{fr ? "0 à 100, deux décimales au maximum. Les lignes déjà gagnées gardent leur tarif." : "0 to 100, at most two decimals. Lines already earned keep their rate."}</p>
                  {errors[key] && <p className="text-xs font-medium text-red-600" role="alert">{errors[key]}</p>}
                </div>
              );
            })}
          </div>
          <p className="text-xs text-slate-400">{fr ? "Les retours client et les remplacements utilisent les mêmes deux tarifs ; un express rapporte les deux à la remise." : "Return and replacement legs use the same two rates; an express handover earns both."}</p>

          {hubs && hubs.hubs.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-sm font-semibold text-slate-800">{fr ? "Tarifs propres à un entrepôt" : "Warehouse rates"}</h4>
              <p className="text-xs text-slate-500">{fr ? "Laissez vide pour appliquer le tarif de la plateforme. Un tarif d'entrepôt, même 0, l'emporte." : "Leave empty to use the platform rate. A warehouse's own rate, even 0, wins."}</p>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs text-slate-500">
                    <tr>
                      <th className="py-1 pr-4 font-medium">{fr ? "Entrepôt" : "Warehouse"}</th>
                      <th className="py-1 pr-4 font-medium">{fr ? "Collecte" : "Pickup"}</th>
                      <th className="py-1 pr-4 font-medium">{fr ? "Livraison" : "Delivery"}</th>
                      <th className="py-1 font-medium" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {hubs.hubs.map((h) => {
                      const d = hubDraft[h.hubId] ?? { pickup: "", delivery: "" };
                      const changed = !sameRate(d.pickup, rateText(h.ratePickupUsd)) || !sameRate(d.delivery, rateText(h.rateDeliveryUsd));
                      return (
                        <tr key={h.hubId}>
                          <td className="py-2 pr-4">{h.name}</td>
                          <td className="py-2 pr-4"><input aria-label={`${h.name} ${fr ? "collecte" : "pickup"}`} className={input} inputMode="decimal" value={d.pickup} placeholder={rateText(hubs.platform.pickupUsd)} onChange={(e) => setHubDraft((cur) => ({ ...cur, [h.hubId]: { ...d, pickup: e.target.value } }))} /></td>
                          <td className="py-2 pr-4"><input aria-label={`${h.name} ${fr ? "livraison" : "delivery"}`} className={input} inputMode="decimal" value={d.delivery} placeholder={rateText(hubs.platform.deliveryUsd)} onChange={(e) => setHubDraft((cur) => ({ ...cur, [h.hubId]: { ...d, delivery: e.target.value } }))} /></td>
                          <td className="py-2">
                            <Button size="sm" variant="secondary" disabled={!changed || busy === `hub:${h.hubId}`} onClick={() => void saveHub(h.hubId)}>{busy === `hub:${h.hubId}` ? "…" : fr ? "Enregistrer" : "Save"}</Button>
                            {errors[`hub:${h.hubId}`] && <p className="mt-1 text-xs font-medium text-red-600" role="alert">{errors[`hub:${h.hubId}`]}</p>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
