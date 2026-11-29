"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorNote, Modal } from "@/components/admin/modal";
import { useLocale } from "@/context/locale-context";
import { useToast } from "@/context/toast-context";
import { socketClient } from "@/lib/realtime/socket-client";
import { fmtDateTime } from "@/lib/logistics";
import { errMsg } from "@/lib/admin-live";
import { normalizeDrcPhone, payoutStatusLabel, payoutStatusVariant, periodLabel, usd, type PayRiderRow, type PayoutAccount, type PayoutRow } from "@/lib/rider-pay";

/**
 * The finance dialogs of rider payouts by mobile money (docs/contracts/rider-incentives.md section 9): confirm "Pay by mobile money"
 * (amount, masked number, lines), edit a rider's payout number, and the payout history. Finance only; the numbers shown outside the
 * edit dialog are always masked by the server.
 */

/** Confirm one payout: what will be sent, to which (masked) number, for how many lines. Sends only the lines of the period shown. */
export function PayMobileMoneyModal({ rider, periodKey, onClose, onDone }: { rider: PayRiderRow; periodKey: string; onClose: () => void; onDone: () => void }) {
  const { locale } = useLocale();
  const fr = locale === "fr";
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const p = await socketClient.request<{ amountUsd: number; reference: string }>("riderPay:payMobileMoney", { riderId: rider.riderId, periodStart: periodKey });
      toast(fr ? `Versement ${p.reference} envoyé · ${usd(p.amountUsd, fr)} : en attente de la confirmation de pawaPay` : `Payout ${p.reference} sent · ${usd(p.amountUsd, fr)}: waiting for pawaPay to confirm`, "success");
      onDone();
      onClose();
    } catch (e) {
      const msg = errMsg(e);
      setError(msg);
      toast(msg, "error");
      onDone();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => !busy && onClose()}
      title={fr ? "Payer par mobile money" : "Pay by mobile money"}
      footer={
        <>
          <Button variant="secondary" size="sm" disabled={busy} onClick={onClose}>{fr ? "Annuler" : "Cancel"}</Button>
          <Button size="sm" disabled={busy} onClick={() => void send()} data-testid="confirm-mobile-money">{busy ? "…" : fr ? "Envoyer le versement" : "Send the payout"}</Button>
        </>
      }
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" data-testid="mobile-money-summary">
        <dt className="text-slate-500">{fr ? "Livreur" : "Rider"}</dt>
        <dd className="font-medium">{rider.riderName}</dd>
        <dt className="text-slate-500">{fr ? "Montant" : "Amount"}</dt>
        <dd className="font-medium">{usd(rider.approvedUsd, fr)}</dd>
        <dt className="text-slate-500">{fr ? "Numéro" : "Number"}</dt>
        <dd>{rider.payoutPhoneMasked ?? "—"}{rider.payoutOperatorLabel ? ` · ${rider.payoutOperatorLabel}` : ""}</dd>
        <dt className="text-slate-500">{fr ? "Période" : "Period"}</dt>
        <dd>{periodLabel({ key: periodKey }, fr)}</dd>
      </dl>
      <p className="text-xs text-slate-500">
        {fr
          ? "Toutes les lignes approuvées de ce livreur sur cette période sont envoyées en un seul versement et verrouillées jusqu'à la réponse de pawaPay. Un ajustement négatif est déduit du montant."
          : "All of this rider's approved lines for this period go out as one payout and are locked until pawaPay answers. A negative adjustment is deducted from the amount."}
      </p>
      <ErrorNote message={error} />
    </Modal>
  );
}

/** Edit a rider's payout number (finance): the full number is read here, only here; an empty number removes it. */
export function PayoutAccountModal({ rider, onClose, onSaved }: { rider: PayRiderRow; onClose: () => void; onSaved: () => void }) {
  const { locale } = useLocale();
  const fr = locale === "fr";
  const { toast } = useToast();
  const [acct, setAcct] = useState<PayoutAccount | null>(null);
  const [phone, setPhone] = useState("");
  const [operator, setOperator] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    socketClient
      .request<PayoutAccount>("riderPay:payoutAccount", { riderId: rider.riderId })
      .then((a) => {
        if (!live) return;
        setAcct(a);
        setPhone(a.phoneFormatted ?? "");
        setOperator(a.operator ?? "");
      })
      .catch((e) => live && setError(errMsg(e)));
    return () => {
      live = false;
    };
  }, [rider.riderId]);

  async function save(remove = false) {
    if (!remove && !normalizeDrcPhone(phone)) {
      setError(fr ? "Saisissez un numéro mobile congolais valide, par exemple +243 81 234 5678." : "Enter a valid DRC mobile number, like +243 81 234 5678.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await socketClient.request("riderPay:setPayoutAccount", { riderId: rider.riderId, phone: remove ? "" : phone.trim(), ...(operator ? { operator } : {}) });
      toast(remove ? (fr ? "Numéro de versement supprimé" : "Payout number removed") : fr ? "Numéro de versement enregistré" : "Payout number saved", "success");
      onSaved();
      onClose();
    } catch (e) {
      const msg = errMsg(e);
      setError(msg);
      toast(msg, "error");
    } finally {
      setBusy(false);
    }
  }

  const input = "input-premium px-3 py-2 text-sm";
  return (
    <Modal
      open
      onClose={() => !busy && onClose()}
      title={`${fr ? "Numéro de versement" : "Payout number"} · ${rider.riderName}`}
      footer={
        <>
          {acct?.phone ? <Button variant="reject" size="sm" disabled={busy} onClick={() => void save(true)}>{fr ? "Supprimer" : "Remove"}</Button> : null}
          <Button variant="secondary" size="sm" disabled={busy} onClick={onClose}>{fr ? "Annuler" : "Cancel"}</Button>
          <Button size="sm" disabled={busy || !acct} onClick={() => void save()}>{busy ? "…" : fr ? "Enregistrer" : "Save"}</Button>
        </>
      }
    >
      <label className="flex flex-col gap-1 text-xs text-slate-500">
        {fr ? "Numéro mobile money (RDC)" : "Mobile-money number (DRC)"}
        <input className={input} value={phone} inputMode="tel" maxLength={24} onChange={(e) => setPhone(e.target.value)} placeholder="+243 81 234 5678" aria-label={fr ? "Numéro mobile money" : "Mobile-money number"} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-slate-500">
        {fr ? "Réseau" : "Network"}
        <select className={input} value={operator} onChange={(e) => setOperator(e.target.value)} aria-label={fr ? "Réseau" : "Network"}>
          <option value="">{acct?.predicts ? (fr ? "Détecté par pawaPay" : "Detected by pawaPay") : fr ? "Choisir un réseau" : "Choose a network"}</option>
          {(acct?.operators ?? []).map((o) => (
            <option key={o.code} value={o.code}>{o.label}</option>
          ))}
        </select>
      </label>
      <p className="text-xs text-slate-500">
        {fr ? "Chaque modification est consignée dans le journal d'audit et le livreur en est informé." : "Every change is written to the audit log and the rider is told."}
      </p>
      <ErrorNote message={error} />
    </Modal>
  );
}

/** The payout history (newest first), optionally of one rider: reference, amount, masked number, status, failure reason, receipt. */
export function PayoutsModal({ rider, onClose }: { rider?: PayRiderRow | null; onClose: () => void }) {
  const { locale } = useLocale();
  const fr = locale === "fr";
  const [rows, setRows] = useState<PayoutRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor?: string) => {
      try {
        const res = await socketClient.request<{ payouts: PayoutRow[]; nextCursor: string | null }>("riderPay:payouts", { ...(rider ? { riderId: rider.riderId } : {}), limit: 20, ...(cursor ? { cursor } : {}) });
        setRows((cur) => (cursor ? [...cur, ...res.payouts.filter((p) => !cur.some((c) => c.id === p.id))] : res.payouts));
        setNext(res.nextCursor);
        setError(null);
      } catch (e) {
        setError(errMsg(e));
      } finally {
        setLoading(false);
        setMore(false);
      }
    },
    [rider],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load of an external resource
    void load();
  }, [load]);

  return (
    <Modal open size="xl" onClose={onClose} title={rider ? `${fr ? "Versements" : "Payouts"} · ${rider.riderName}` : fr ? "Versements par mobile money" : "Mobile-money payouts"} footer={<Button variant="secondary" size="sm" onClick={onClose}>{fr ? "Fermer" : "Close"}</Button>}>
      {error ? <ErrorNote message={error} /> : loading ? <p className="text-slate-500">{fr ? "Chargement…" : "Loading…"}</p> : rows.length === 0 ? <p className="text-slate-500">{fr ? "Aucun versement." : "No payouts yet."}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm" data-testid="rider-payouts">
            <thead className="text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-4 font-medium">{fr ? "Date" : "Date"}</th>
                <th className="py-1 pr-4 font-medium">{fr ? "Référence" : "Reference"}</th>
                {rider ? null : <th className="py-1 pr-4 font-medium">{fr ? "Livreur" : "Rider"}</th>}
                <th className="py-1 pr-4 font-medium">{fr ? "Montant" : "Amount"}</th>
                <th className="py-1 pr-4 font-medium">{fr ? "Numéro" : "Number"}</th>
                <th className="py-1 pr-4 font-medium">{fr ? "Lignes" : "Lines"}</th>
                <th className="py-1 font-medium">{fr ? "Statut" : "Status"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rows.map((p) => (
                <tr key={p.id} data-payout-status={p.status}>
                  <td className="whitespace-nowrap py-2 pr-4 text-slate-600">{fmtDateTime(p.createdAt, fr)}</td>
                  <td className="py-2 pr-4">{p.reference}</td>
                  {rider ? null : <td className="py-2 pr-4">{p.riderName ?? "—"}</td>}
                  <td className="py-2 pr-4 font-medium">{usd(p.amountUsd, fr)}</td>
                  <td className="py-2 pr-4">{p.phoneMasked}{p.operatorLabel ? <span className="ml-1 text-xs text-slate-500">{p.operatorLabel}</span> : null}</td>
                  <td className="py-2 pr-4">{p.lineCount}</td>
                  <td className="py-2">
                    <Badge variant={payoutStatusVariant(p.status)}>{payoutStatusLabel(p.status, fr)}</Badge>
                    {p.status === "paid" && p.receiptRef ? <p className="mt-1 text-xs text-slate-500">{fr ? "reçu" : "receipt"} {p.receiptRef}</p> : null}
                    {p.status === "failed" && p.failureReason ? <p className="mt-1 text-xs text-red-600">{p.failureReason}</p> : null}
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
  );
}
