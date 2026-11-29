"use client";

import { useCallback, useEffect, useState } from "react";
import { Banknote, CheckCheck, Clock, Package, Send } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatCard } from "@/components/ui/stat-card";
import { ErrorNote, Modal } from "@/components/admin/modal";
import { NoticeBar } from "@/components/admin/notice-bar";
import { useLocale } from "@/context/locale-context";
import { useRealtime } from "@/context/realtime-context";
import { useToast } from "@/context/toast-context";
import { csvDownloadedText } from "@/lib/csv-toast";
import { socketClient } from "@/lib/realtime/socket-client";
import { saveCsvText } from "@/lib/seller-finance";
import { fmtDateTime } from "@/lib/logistics";
import { errMsg } from "@/lib/admin-live";
import { PayMobileMoneyModal, PayoutAccountModal, PayoutsModal } from "@/components/rider-pay/rider-payout-dialogs";
import {
  isAdjustment,
  mergeLines,
  payBasisLabel,
  payoutBlock,
  payoutStatusLabel,
  payoutStatusVariant,
  reasonLabel,
  payLegLabel,
  payRefOk,
  payStatusLabel,
  payStatusVariant,
  periodLabel,
  usd,
  voidReasonOk,
  type PayLine,
  type PayLines,
  type PayList,
  type PayRiderRow,
} from "@/lib/rider-pay";

const PAGE = 25;

type Action = { kind: "approve" | "pay"; rider?: PayRiderRow } | null;

/**
 * Rider pay for one period: per rider the parcels picked up and delivered, the amount and where it stands (pending -> approved ->
 * paid), with approve, mark paid (with the payment reference), void (with a reason) and a CSV. Finance reads and acts; a warehouse
 * manager reads their own warehouse (`readOnly`): the server decides, this page only follows it (`canManage`).
 * Docs: docs/contracts/rider-incentives.md.
 */
export function RiderPayPanel({ readOnly = false }: { readOnly?: boolean }) {
  const { locale } = useLocale();
  const fr = locale === "fr";
  const rt = useRealtime();
  const { toast } = useToast();
  const connected = rt.status === "connected";
  const [period, setPeriod] = useState<string>("");
  const [data, setData] = useState<PayList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");
  const [exporting, setExporting] = useState(false);
  const [action, setAction] = useState<Action>(null);
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [linesOf, setLinesOf] = useState<PayRiderRow | null>(null);
  const [mobileFor, setMobileFor] = useState<PayRiderRow | null>(null);
  const [accountFor, setAccountFor] = useState<PayRiderRow | null>(null);
  const [history, setHistory] = useState<{ rider: PayRiderRow | null } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await socketClient.request<PayList>("riderPay:list", { ...(period ? { period } : {}), ...(status ? { status } : {}) });
      setData(res);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [status, period]);

  useEffect(() => {
    if (!connected) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load of an external resource
    void load();
  }, [connected, load]);

  // Live: a line was earned, approved, paid or voided somewhere.
  useEffect(() => {
    if (!connected) return;
    const sock = socketClient.current;
    const on = () => void load();
    sock?.on("riderPay:updated", on);
    return () => {
      sock?.off("riderPay:updated", on);
    };
  }, [connected, load]);

  const manage = !!data?.canManage && !readOnly;
  const totals = data?.totals;

  async function exportCsv() {
    setExporting(true);
    try {
      const res = await socketClient.request<{ filename: string; csv: string; rows: number; truncated: boolean }>("riderPay:export", { ...(period ? { period } : data ? { period: data.period.key } : {}), ...(status ? { status } : {}), locale });
      saveCsvText(res.filename, res.csv);
      toast(csvDownloadedText(fr, res), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setExporting(false);
    }
  }

  function open(kind: "approve" | "pay", rider?: PayRiderRow) {
    setAction({ kind, rider });
    setReference("");
    setDialogError(null);
  }

  async function submit() {
    if (!action || !data) return;
    if (action.kind === "pay" && !payRefOk(reference)) {
      setDialogError(fr ? "Saisissez la référence du paiement (2 caractères minimum)." : "Enter the payment reference (2 characters minimum).");
      return;
    }
    setBusy(true);
    setDialogError(null);
    try {
      const scope = { period: data.period.key, ...(action.rider ? { riderId: action.rider.riderId } : {}) };
      if (action.kind === "approve") {
        const r = await socketClient.request<{ updated: number; amountUsd: number }>("riderPay:approve", scope);
        toast(fr ? `${r.updated} ligne(s) approuvée(s) · ${usd(r.amountUsd, fr)}` : `${r.updated} line(s) approved · ${usd(r.amountUsd, fr)}`, "success");
      } else {
        const r = await socketClient.request<{ updated: number; amountUsd: number }>("riderPay:markPaid", { ...scope, reference: reference.trim() });
        toast(fr ? `${r.updated} ligne(s) marquée(s) payée(s) · ${usd(r.amountUsd, fr)}` : `${r.updated} line(s) marked paid · ${usd(r.amountUsd, fr)}`, "success");
      }
      setAction(null);
      void load();
    } catch (e) {
      setDialogError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const periods = data ? (data.periods.includes(data.period.key) ? data.periods : [data.period.key, ...data.periods]) : [];
  const select = "rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm";
  const pendingAll = totals?.pendingUsd ?? 0;
  const approvedAll = totals?.approvedUsd ?? 0;

  return (
    <div className="space-y-6" data-testid="rider-pay">
      {!connected || loading ? <p className="text-sm text-slate-500">{fr ? "Chargement…" : "Loading…"}</p> : null}
      {error && <NoticeBar tone="warn">{error}</NoticeBar>}
      {data && !data.enabled && (
        <NoticeBar tone="warn">
          {fr ? "Les primes par colis sont désactivées : rien n'est crédité en ce moment. Les lignes déjà gagnées restent ici." : "Per-parcel incentives are switched off: nothing is being credited right now. Lines already earned stay here."}
        </NoticeBar>
      )}
      {data && manage && data.mobileMoney && !data.mobileMoney.connected && (
        <NoticeBar tone="info">{payoutBlock({ approvedUsd: 1, hasPayoutAccount: true }, data.mobileMoney, fr)}</NoticeBar>
      )}
      {readOnly && <NoticeBar tone="info">{fr ? "Lecture seule : la finance approuve, paie et annule." : "Read only: finance approves, pays and voids."}</NoticeBar>}

      {data && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-xs text-slate-500">
              {fr ? "Période" : "Period"}
              <select className={select} value={data.period.key} onChange={(e) => setPeriod(e.target.value)} aria-label={fr ? "Période" : "Period"}>
                {periods.map((k) => (
                  <option key={k} value={k}>{periodLabel({ key: k }, fr)}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-500">
              {fr ? "Statut" : "Status"}
              <select className={select} value={status} onChange={(e) => setStatus(e.target.value)} aria-label={fr ? "Statut" : "Status"}>
                <option value="">{fr ? "Tous" : "All"}</option>
                {(["pending", "approved", "sending", "paid", "voided"] as const).map((s) => (
                  <option key={s} value={s}>{payStatusLabel(s, fr)}</option>
                ))}
              </select>
            </label>
            <div className="ml-auto flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" disabled={exporting} onClick={() => void exportCsv()}>
                {exporting ? "…" : fr ? "Exporter en CSV" : "Export CSV"}
              </Button>
              {manage && (
                <>
                  <Button variant="secondary" size="sm" onClick={() => setHistory({ rider: null })}>{fr ? "Versements" : "Payouts"}</Button>
                  <Button variant="approve" size="sm" disabled={pendingAll <= 0} onClick={() => open("approve")}>
                    {fr ? "Tout approuver" : "Approve all"}
                  </Button>
                  <Button size="sm" disabled={approvedAll <= 0} onClick={() => open("pay")}>
                    {fr ? "Tout marquer payé" : "Mark all paid"}
                  </Button>
                </>
              )}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard title={fr ? "Colis" : "Parcels"} value={totals?.parcels ?? 0} icon={Package} />
            <StatCard title={fr ? "En attente" : "Pending"} value={usd(totals?.pendingUsd, fr)} icon={Clock} />
            <StatCard title={fr ? "Approuvé" : "Approved"} value={usd(totals?.approvedUsd, fr)} icon={CheckCheck} />
            {(totals?.sendingUsd ?? 0) !== 0 && <StatCard title={fr ? "En cours d'envoi" : "Sending"} value={usd(totals?.sendingUsd, fr)} icon={Send} />}
            <StatCard title={fr ? "Payé" : "Paid"} value={usd(totals?.paidUsd, fr)} icon={Banknote} />
          </div>

          <Card>
            <CardContent className="p-0">
              <DataTable
                emptyMessage={fr ? "Aucune prime sur cette période." : "No incentive lines in this period."}
                columns={[
                  { key: "riderName", label: fr ? "Livreur" : "Rider", primary: true, render: (r) => (
                    <div>
                      <p className="font-medium text-slate-900">{String(r.riderName)}</p>
                      {r.hubName ? <p className="text-xs text-slate-500">{String(r.hubName)}</p> : null}
                    </div>
                  ) },
                  ...(manage
                    ? [
                        { key: "payoutPhoneMasked", label: fr ? "Numéro de versement" : "Payout number", render: (r: Record<string, unknown>) => {
                          const row = r as unknown as PayRiderRow;
                          return (
                            <div data-testid="payout-number">
                              {row.hasPayoutAccount ? (
                                <p className="whitespace-nowrap">{row.payoutPhoneMasked}{row.payoutOperatorLabel ? <span className="ml-1 text-xs text-slate-500">{row.payoutOperatorLabel}</span> : null}</p>
                              ) : (
                                <p className="text-xs text-amber-700">{fr ? "Non renseigné" : "Not set"}</p>
                              )}
                              <button type="button" className="text-xs text-[var(--primary)] underline" onClick={() => setAccountFor(row)}>{row.hasPayoutAccount ? (fr ? "Modifier" : "Edit") : fr ? "Ajouter" : "Add"}</button>
                            </div>
                          );
                        } },
                      ]
                    : []),
                  { key: "pickups", label: fr ? "Collectes" : "Pickups" },
                  { key: "deliveries", label: fr ? "Livraisons" : "Deliveries" },
                  { key: "parcels", label: fr ? "Colis" : "Parcels" },
                  { key: "amountUsd", label: fr ? "Montant" : "Amount", render: (r) => <span className="font-medium">{usd(r.amountUsd as number, fr)}</span> },
                  { key: "status", label: fr ? "Statut" : "Status", render: (r) => {
                    const row = r as unknown as PayRiderRow;
                    return (
                      <div>
                        <Badge variant={payStatusVariant(row.status)}>{payStatusLabel(row.status, fr)}</Badge>
                        {row.status === "mixed" && (
                          <p className="mt-1 text-xs text-slate-500">
                            {[row.pendingUsd > 0 ? `${payStatusLabel("pending", fr)} ${usd(row.pendingUsd, fr)}` : "", row.approvedUsd > 0 ? `${payStatusLabel("approved", fr)} ${usd(row.approvedUsd, fr)}` : "", (row.sendingUsd ?? 0) > 0 ? `${payStatusLabel("sending", fr)} ${usd(row.sendingUsd, fr)}` : "", row.paidUsd > 0 ? `${payStatusLabel("paid", fr)} ${usd(row.paidUsd, fr)}` : ""].filter(Boolean).join(" · ")}
                          </p>
                        )}
                        {manage && row.lastPayout && row.lastPayout.status !== "paid" && (
                          <p className="mt-1 text-xs">
                            <Badge variant={payoutStatusVariant(row.lastPayout.status)}>{payoutStatusLabel(row.lastPayout.status, fr)}</Badge>
                            {row.lastPayout.status === "failed" && row.lastPayout.failureReason ? <span className="ml-1 text-red-600">{row.lastPayout.failureReason}</span> : null}
                          </p>
                        )}
                      </div>
                    );
                  } },
                  { key: "actions", label: fr ? "Actions" : "Actions", render: (r) => {
                    const row = r as unknown as PayRiderRow;
                    return (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button variant="secondary" size="sm" onClick={() => setLinesOf(row)}>{fr ? "Détail" : "Lines"}</Button>
                        {manage && row.pendingUsd > 0 && <Button variant="approve" size="sm" onClick={() => open("approve", row)}>{fr ? "Approuver" : "Approve"}</Button>}
                        {manage && row.approvedUsd > 0 && <Button size="sm" onClick={() => open("pay", row)}>{fr ? "Marquer payé" : "Mark paid"}</Button>}
                        {manage && row.approvedUsd > 0 && (
                          <Button size="sm" variant="secondary" data-testid="pay-mobile-money" disabled={!!payoutBlock(row, data.mobileMoney, fr)} title={payoutBlock(row, data.mobileMoney, fr) ?? undefined} onClick={() => setMobileFor(row)}>
                            {fr ? "Payer par mobile money" : "Pay by mobile money"}
                          </Button>
                        )}
                        {manage && row.lastPayout && <Button variant="secondary" size="sm" onClick={() => setHistory({ rider: row })}>{fr ? "Versements" : "Payouts"}</Button>}
                      </div>
                    );
                  } },
                ]}
                data={data.riders as unknown as Record<string, unknown>[]}
              />
            </CardContent>
          </Card>
        </>
      )}

      <Modal
        open={!!action}
        onClose={() => !busy && setAction(null)}
        title={action?.kind === "approve" ? (fr ? "Approuver les primes" : "Approve incentives") : fr ? "Marquer les primes comme payées" : "Mark incentives as paid"}
        footer={
          <>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => setAction(null)}>{fr ? "Annuler" : "Cancel"}</Button>
            <Button size="sm" disabled={busy} onClick={() => void submit()}>
              {busy ? "…" : action?.kind === "approve" ? (fr ? "Approuver" : "Approve") : fr ? "Marquer payé" : "Mark paid"}
            </Button>
          </>
        }
      >
        {data && action && (
          <>
            <p>
              {action.kind === "approve"
                ? fr
                  ? `Approuver ${usd(action.rider ? action.rider.pendingUsd : pendingAll, fr)} en attente`
                  : `Approve ${usd(action.rider ? action.rider.pendingUsd : pendingAll, fr)} pending`
                : fr
                  ? `Marquer ${usd(action.rider ? action.rider.approvedUsd : approvedAll, fr)} approuvés comme payés`
                  : `Mark ${usd(action.rider ? action.rider.approvedUsd : approvedAll, fr)} approved as paid`}
              {" · "}
              {action.rider ? action.rider.riderName : fr ? "tous les livreurs" : "all riders"} · {periodLabel(data.period, fr)}
            </p>
            {action.kind === "pay" && (
              <>
                <p className="text-xs text-slate-500">
                  {fr ? "Le paiement se fait hors de l'application (espèces, mobile money). Saisissez la référence : le livreur est prévenu." : "The payment is made outside the app (cash, mobile money). Enter its reference: the rider is told."}
                </p>
                <label className="flex flex-col gap-1 text-xs text-slate-500">
                  {fr ? "Référence du paiement" : "Payment reference"}
                  <input className="input-premium px-3 py-2 text-sm" value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} placeholder={fr ? "ex. MP-2026-1123" : "e.g. MP-2026-1123"} />
                </label>
              </>
            )}
            <ErrorNote message={dialogError} />
          </>
        )}
      </Modal>

      {mobileFor && data && <PayMobileMoneyModal rider={mobileFor} periodKey={data.period.key} onClose={() => setMobileFor(null)} onDone={() => void load()} />}
      {accountFor && <PayoutAccountModal rider={accountFor} onClose={() => setAccountFor(null)} onSaved={() => void load()} />}
      {history && <PayoutsModal rider={history.rider} onClose={() => setHistory(null)} />}
      {linesOf && data && <LinesModal rider={linesOf} periodKey={data.period.key} status={status} manage={manage} onClose={() => setLinesOf(null)} onChanged={() => void load()} />}
    </div>
  );
}

/** One rider's lines for the period: each line with its order, parcels, rate, amount and step, and a void with a reason (finance). */
function LinesModal({ rider, periodKey, status, manage, onClose, onChanged }: { rider: PayRiderRow; periodKey: string; status: string; manage: boolean; onClose: () => void; onChanged: () => void }) {
  const { locale } = useLocale();
  const fr = locale === "fr";
  const { toast } = useToast();
  const [lines, setLines] = useState<PayLine[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<PayLine | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor?: string) => {
      try {
        const res = await socketClient.request<PayLines>("riderPay:list", { riderId: rider.riderId, period: periodKey, limit: PAGE, ...(status ? { status } : {}), ...(cursor ? { cursor } : {}) });
        setLines((cur) => (cursor ? mergeLines(cur, res.lines) : res.lines));
        setNext(res.nextCursor);
        setError(null);
      } catch (e) {
        setError(errMsg(e));
      } finally {
        setLoading(false);
        setMore(false);
      }
    },
    [rider.riderId, periodKey, status],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load of an external resource
    void load();
  }, [load]);

  async function confirmVoid() {
    if (!voiding) return;
    if (!voidReasonOk(reason)) {
      setVoidError(fr ? "Indiquez un motif (3 caractères minimum)." : "Give a reason (3 characters minimum).");
      return;
    }
    setBusy(true);
    setVoidError(null);
    try {
      await socketClient.request("riderPay:void", { id: voiding.id, reason: reason.trim() });
      toast(fr ? "Ligne annulée" : "Line voided", "success");
      setVoiding(null);
      setReason("");
      await load();
      onChanged();
    } catch (e) {
      setVoidError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Modal open size="xl" onClose={onClose} title={`${rider.riderName} · ${periodLabel({ key: periodKey }, fr)}`} footer={<Button variant="secondary" size="sm" onClick={onClose}>{fr ? "Fermer" : "Close"}</Button>}>
        {error ? <ErrorNote message={error} /> : loading ? <p className="text-slate-500">{fr ? "Chargement…" : "Loading…"}</p> : lines.length === 0 ? <p className="text-slate-500">{fr ? "Aucune ligne." : "No lines."}</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" data-testid="rider-pay-lines">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-4 font-medium">{fr ? "Date" : "Date"}</th>
                  <th className="py-1 pr-4 font-medium">{fr ? "Commande" : "Order"}</th>
                  <th className="py-1 pr-4 font-medium">{fr ? "Pour" : "For"}</th>
                  <th className="py-1 pr-4 font-medium">{fr ? "Colis" : "Parcels"}</th>
                  <th className="py-1 pr-4 font-medium">{fr ? "Tarif" : "Rate"}</th>
                  <th className="py-1 pr-4 font-medium">{fr ? "Montant" : "Amount"}</th>
                  <th className="py-1 pr-4 font-medium">{fr ? "Statut" : "Status"}</th>
                  <th className="py-1 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {lines.map((l) => (
                  <tr key={l.id} data-line-status={l.status}>
                    <td className="whitespace-nowrap py-2 pr-4 text-slate-600">{fmtDateTime(l.earnedAt, fr)}</td>
                    <td className="py-2 pr-4">{l.orderReference}<span className="ml-1 text-xs text-slate-500">{payLegLabel(l.kind, fr)}</span>{isAdjustment(l) ? <Badge variant="danger" className="ml-2">{fr ? "Ajustement" : "Adjustment"}</Badge> : null}</td>
                    <td className="py-2 pr-4">{payBasisLabel(l.basis, fr)}</td>
                    <td className="py-2 pr-4">{l.parcels}</td>
                    <td className="py-2 pr-4">{usd(l.rateUsd, fr)}</td>
                    <td className={`py-2 pr-4 font-medium ${l.status === "voided" ? "text-slate-400 line-through" : ""}`}>{usd(l.amountUsd, fr)}</td>
                    <td className="py-2 pr-4">
                      <Badge variant={payStatusVariant(l.status)}>{payStatusLabel(l.status, fr)}</Badge>
                      {l.paidRef && l.status === "paid" ? <p className="mt-1 text-xs text-slate-500">{fr ? "réf." : "ref"} {l.paidRef}</p> : null}
                      {l.voidReason ? <p className="mt-1 text-xs text-slate-500">{reasonLabel(l.voidReason, fr)}</p> : null}
                      {isAdjustment(l) && l.adjustReason ? <p className="mt-1 text-xs text-slate-500">{reasonLabel(l.adjustReason, fr)}</p> : null}
                      {l.status === "approved" && l.payoutNote ? <p className="mt-1 text-xs text-red-600">{fr ? "Dernier versement refusé : " : "Last payout failed: "}{l.payoutNote}</p> : null}
                      {l.status === "paid" && l.payoutId ? <p className="mt-1 text-xs text-slate-500">{fr ? "par mobile money" : "by mobile money"}</p> : null}
                    </td>
                    <td className="py-2">
                      {manage && l.status !== "voided" && l.status !== "sending" ? <Button variant="reject" size="sm" onClick={() => { setVoiding(l); setReason(""); setVoidError(null); }}>{fr ? "Annuler" : "Void"}</Button> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {next && (
          <Button variant="secondary" size="sm" disabled={more} onClick={() => { setMore(true); void load(next); }}>
            {more ? "…" : fr ? "Voir plus" : "Show more"}
          </Button>
        )}
      </Modal>

      <Modal
        open={!!voiding}
        onClose={() => !busy && setVoiding(null)}
        title={fr ? "Annuler cette ligne" : "Void this line"}
        footer={
          <>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => setVoiding(null)}>{fr ? "Retour" : "Back"}</Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void confirmVoid()}>{busy ? "…" : fr ? "Annuler la ligne" : "Void the line"}</Button>
          </>
        }
      >
        {voiding && (
          <>
            <p>{voiding.orderReference} · {payBasisLabel(voiding.basis, fr)} · {voiding.parcels} {fr ? "colis" : "parcel(s)"} · {usd(voiding.amountUsd, fr)}</p>
            <p className="text-xs text-slate-500">{fr ? "Le montant n'est jamais modifié : la ligne reste, annulée, avec son motif." : "The amount is never edited: the line stays, voided, with its reason."}</p>
            <label className="flex flex-col gap-1 text-xs text-slate-500">
              {fr ? "Motif" : "Reason"}
              <input className="input-premium px-3 py-2 text-sm" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
            </label>
            <ErrorNote message={voidError} />
          </>
        )}
      </Modal>
    </>
  );
}
