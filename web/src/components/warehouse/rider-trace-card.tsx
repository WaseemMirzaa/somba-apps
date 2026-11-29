"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { MapPin } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DetailGridSection } from "@/components/ui/detail-grid";
import { useLocale } from "@/context/locale-context";
import { useRealtime } from "@/context/realtime-context";
import { useToast } from "@/context/toast-context";
import { LEG_KIND, fmtDateTime, pickL, useWarehouseSelf } from "@/lib/logistics";
import { socketClient } from "@/lib/realtime/socket-client";
import { saveCsvText } from "@/lib/seller-finance";
import { useOpsPath } from "@/lib/ops-path";
import { actorText, dayInputValue, mayReadRiderTrace, mergeRows, parcelsText, placeLink, reasonText, traceLabel, type TracePage, type TraceRow } from "@/lib/trace";
import { errorMessage } from "@/lib/warehouse-live";

const PAGE = 50;

/**
 * One rider's history on the staff rider page (warehouse portal and admin portal share it): every assignment, pick-up, hand-over,
 * failed attempt and scan-in of the rider over a period, newest first, with a CSV of the same period. Read from `trace:list`
 * and `trace:export`; the server decides who may (the desk admins; supervisors and managers of the rider's warehouse).
 */
export function RiderTraceCard({ riderId }: { riderId: string }) {
  const { locale } = useLocale();
  const fr = locale === "fr";
  const rt = useRealtime();
  const self = useWarehouseSelf();
  const ops = useOpsPath();
  const { toast } = useToast();
  const allowed = mayReadRiderTrace(self.role, self.tier);
  const connected = rt.status === "connected";
  const [from, setFrom] = useState(() => dayInputValue(6));
  const [to, setTo] = useState(() => dayInputValue(0));
  const [rows, setRows] = useState<TraceRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const periodOk = !!from && !!to && from <= to;

  const load = useCallback(
    async (cursor?: string) => {
      try {
        const res = await socketClient.request<TracePage>("trace:list", { riderId, from, to, limit: PAGE, ...(cursor ? { cursor } : {}) });
        setRows((cur) => (cursor ? mergeRows(cur, res.items) : res.items));
        setNext(res.nextCursor);
        setError(null);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setLoading(false);
        setMore(false);
      }
    },
    [riderId, from, to],
  );

  useEffect(() => {
    if (!allowed || !connected || !periodOk) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of an external resource
    void load();
  }, [allowed, connected, periodOk, load]);

  async function exportCsv() {
    setExporting(true);
    try {
      const res = await socketClient.request<{ filename: string; csv: string; rows: number; truncated: boolean }>("trace:export", { riderId, from, to, locale });
      saveCsvText(res.filename, res.csv);
      toast(res.truncated ? (fr ? `Export CSV téléchargé (${res.rows} premières lignes)` : `CSV downloaded (first ${res.rows} rows)`) : fr ? "Export CSV téléchargé" : "CSV downloaded");
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setExporting(false);
    }
  }

  if (!allowed) return null;
  const input = "rounded-lg border border-[var(--border)] px-2 py-1.5 text-sm";

  return (
    <DetailGridSection
      title={fr ? "Historique du livreur" : "Rider history"}
      span={3}
      action={
        <Button variant="secondary" size="sm" disabled={exporting || !periodOk} onClick={() => void exportCsv()}>
          {exporting ? "…" : fr ? "Exporter en CSV" : "Export CSV"}
        </Button>
      }
    >
      <div data-testid="rider-trace" className="space-y-3">
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="flex flex-col gap-1 text-xs text-slate-500">
            {fr ? "Du" : "From"}
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={input} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-500">
            {fr ? "Au" : "To"}
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={input} />
          </label>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-red-700">{error}</p>
        ) : loading ? (
          <p className="text-sm text-slate-500">{fr ? "Chargement…" : "Loading…"}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-slate-500">{fr ? "Aucun mouvement sur cette période." : "Nothing recorded in this period."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-4 font-medium">{fr ? "Heure" : "Time"}</th>
                  <th className="py-1 pr-4 font-medium">{fr ? "Événement" : "Event"}</th>
                  <th className="py-1 pr-4 font-medium">{fr ? "Commande" : "Order"}</th>
                  <th className="py-1 pr-4 font-medium">{fr ? "Colis" : "Parcels"}</th>
                  <th className="py-1 pr-4 font-medium">{fr ? "Fait par" : "Done by"}</th>
                  <th className="py-1 font-medium">{fr ? "Lieu" : "Place"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {rows.map((r) => {
                  const link = placeLink(r.lat, r.lng);
                  const why = reasonText(r.reason, fr);
                  return (
                    <tr key={r.id} data-trace-type={r.type}>
                      <td className="whitespace-nowrap py-2 pr-4 text-slate-600">{fmtDateTime(r.at, fr)}</td>
                      <td className="py-2 pr-4">
                        <Badge variant={r.type === "failed" || r.type === "voided" ? "danger" : r.type === "delivered" || r.type === "scanned_in" ? "success" : "default"}>{traceLabel(r.type, fr)}</Badge>
                        {why && <span className="ml-2 text-xs text-slate-500">{why}</span>}
                      </td>
                      <td className="py-2 pr-4">
                        <Link href={ops(`/tasks/${r.taskId}`)} className="text-[var(--primary)] hover:underline">{r.orderReference}</Link>
                        <span className="ml-1 text-xs text-slate-500">{pickL(LEG_KIND[r.kind as keyof typeof LEG_KIND], fr) || r.kind}</span>
                      </td>
                      <td className="py-2 pr-4">{parcelsText(r.parcelCount, fr)}</td>
                      <td className="py-2 pr-4 text-slate-600">{actorText(r, fr) || "—"}</td>
                      <td className="py-2">
                        {link ? (
                          <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[var(--primary)] hover:underline">
                            <MapPin className="h-3 w-3" />
                            {fr ? "Carte" : "Map"}
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {next && (
          <Button variant="secondary" size="sm" disabled={more} onClick={() => { setMore(true); void load(next); }}>
            {more ? "…" : fr ? "Voir plus" : "Show more"}
          </Button>
        )}
      </div>
    </DetailGridSection>
  );
}
