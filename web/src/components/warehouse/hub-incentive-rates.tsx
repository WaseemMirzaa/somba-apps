"use client";

import { useEffect, useState } from "react";
import { DetailSection, InfoGrid } from "@/components/ui/info-grid";
import { useLocale } from "@/context/locale-context";
import { useRealtime } from "@/context/realtime-context";
import { socketClient } from "@/lib/realtime/socket-client";
import { useHubScope } from "@/lib/warehouse";
import { errorMessage } from "@/lib/warehouse-live";
import { usd, type HubRates } from "@/lib/rider-pay";

/**
 * The per-parcel rider incentive rates in force at this warehouse, read only: its own rate when finance set one, else the platform's.
 * The manager sees them here; finance changes them (Rider pay).
 */
export function HubIncentiveRates() {
  const { locale } = useLocale();
  const fr = locale === "fr";
  const rt = useRealtime();
  const { effectiveHubId } = useHubScope();
  const [data, setData] = useState<HubRates | null>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connected = rt.status === "connected";

  useEffect(() => {
    if (!connected) return;
    let alive = true;
    const load = () => {
      socketClient
        .request<HubRates>("riderPay:hubRates")
        .then((r) => alive && (setData(r), setError(null)))
        .catch((e) => alive && setError(errorMessage(e)));
    };
    load();
    const sock = socketClient.current;
    const onSettings = (all: Record<string, string>) => {
      if (all && typeof all === "object") setEnabled(all.riderIncentivesEnabled === "true");
      load();
    };
    const onHub = () => load();
    sock?.on("settings:updated", onSettings);
    sock?.on("hubSettings:updated", onHub);
    socketClient.request<Record<string, string>>("settings:get").then((s) => alive && setEnabled(s.riderIncentivesEnabled === "true")).catch(() => undefined);
    return () => {
      alive = false;
      sock?.off("settings:updated", onSettings);
      sock?.off("hubSettings:updated", onHub);
    };
  }, [connected]);

  const hub = data ? (data.hubs.find((h) => h.hubId === effectiveHubId) ?? (data.hubs.length === 1 ? data.hubs[0] : null)) : null;
  const rate = (own: number | null | undefined, platform: number | undefined) =>
    typeof own === "number" ? `${usd(own, fr)} ${fr ? "(tarif de l'entrepôt)" : "(this warehouse's rate)"}` : typeof platform === "number" ? `${usd(platform, fr)} ${fr ? "(tarif de la plateforme)" : "(platform rate)"}` : "…";

  return (
    <DetailSection title={fr ? "Primes des livreurs (par colis)" : "Rider incentives (per parcel)"}>
      {error && <p role="alert" className="mb-2 text-sm text-red-700">{error}</p>}
      <InfoGrid
        items={[
          { label: fr ? "Primes" : "Incentives", value: enabled == null ? "…" : enabled ? (fr ? "Activées" : "On") : fr ? "Désactivées" : "Off" },
          { label: fr ? "Par colis collecté" : "Per parcel picked up", value: rate(hub?.ratePickupUsd, data?.platform.pickupUsd) },
          { label: fr ? "Par colis livré" : "Per parcel delivered", value: rate(hub?.rateDeliveryUsd, data?.platform.deliveryUsd) },
        ]}
      />
      <p className="mt-2 text-xs text-slate-500">{fr ? "Lecture seule : la finance fixe les tarifs, approuve et paie." : "Read only: finance sets the rates, approves and pays."}</p>
    </DetailSection>
  );
}
