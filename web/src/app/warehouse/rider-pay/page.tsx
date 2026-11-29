"use client";

import { PageHeader } from "@/components/ui/page-header";
import { RiderPayPanel } from "@/components/rider-pay/rider-pay-panel";
import { useLocale } from "@/context/locale-context";

/** Rider pay of this warehouse, read only (the manager sees what finance approves and pays; the server limits it to their warehouse). */
export default function WarehouseRiderPayPage() {
  const { t, locale } = useLocale();
  const fr = locale === "fr";
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("riderPay")}
        subtitle={fr ? "Les primes des livreurs de votre entrepôt, en lecture seule" : "The incentives of your warehouse's riders, read only"}
        breadcrumbs={[{ label: fr ? "Entrepôt" : "Warehouse", href: "/warehouse" }, { label: t("riderPay") }]}
      />
      <RiderPayPanel readOnly />
    </div>
  );
}
