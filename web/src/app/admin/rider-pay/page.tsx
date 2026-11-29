"use client";

import { PageHeader } from "@/components/ui/page-header";
import { NoticeBar } from "@/components/admin/notice-bar";
import { RiderIncentivesCard } from "@/components/rider-pay/rider-incentives-card";
import { RiderPayPanel } from "@/components/rider-pay/rider-pay-panel";
import { useLocale } from "@/context/locale-context";
import { adminBreadcrumb } from "@/lib/admin-i18n";
import { useRole } from "@/lib/admin-live";
import { mayManagePay } from "@/lib/rider-pay";

/**
 * Rider pay (Finance): the per-parcel incentive of each rider for a pay week: approve, mark paid with the payment reference, void
 * with a reason, export. The rates and the switch sit below. Reads `riderPay:*` (docs/contracts/rider-incentives.md).
 */
export default function AdminRiderPayPage() {
  const { t, locale } = useLocale();
  const fr = locale === "fr";
  const role = useRole();
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("riderPay")}
        subtitle={fr ? "Primes par colis collecté et livré : approbation, paiement et export" : "Per-parcel incentives for parcels picked up and delivered: approval, payment and export"}
        breadcrumbs={[adminBreadcrumb(locale), { label: t("riderPay") }]}
      />
      {!mayManagePay(role) && <NoticeBar tone="warn">{fr ? "Seuls l'admin et la finance peuvent approuver, payer ou annuler." : "Only admin and finance can approve, pay or void."}</NoticeBar>}
      <RiderPayPanel />
      {mayManagePay(role) && <RiderIncentivesCard />}
    </div>
  );
}
