"use client";

import { useCallback, useEffect, useState } from "react";
import { MapPin } from "lucide-react";
import { DetailGridSection } from "@/components/ui/detail-grid";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/context/locale-context";
import { useRealtime } from "@/context/realtime-context";
import { LEG_KIND, fmtDateTime, pickL } from "@/lib/logistics";
import { socketClient } from "@/lib/realtime/socket-client";
import { cn } from "@/lib/utils";
import { mayReadTrace, mergeRows, parcelsText, placeLink, traceDetail, traceLabel, type TracePage, type TraceRow } from "@/lib/trace";
import { errorMessage } from "@/lib/warehouse-live";

const PAGE = 50;
/** Rows that end a leg badly read red; the rest read as progress. */
const BAD = new Set(["failed", "voided", "returned"]);
/** A change of hands is not the parcel moving: it reads grey. */
const SOFT = new Set(["assigned", "unassigned"]);

/**
 * The trace of one leg (`taskId`) or of a whole order (`orderId`, every leg the viewer may see): time, what happened, who held it and
 * who did it, where the rider was (a map link), and how many parcels (with their codes). Oldest first. Read from `trace:list`
 * and kept live by the task updates. The server decides who may read it (the desk admins, and the warehouse staff of the leg's
 * warehouses); this card is not rendered for anybody else.
 */
export function TraceTimeline({ taskId, orderId, span = 3 }: { taskId?: string; orderId?: string; span?: 1 | 2 | 3 }) {
  const { locale } = useLocale();
  const fr = locale === "fr";
  const rt = useRealtime();
  const allowed = mayReadTrace(rt.user?.role);
  const connected = rt.status === "connected";
  const [rows, setRows] = useState<TraceRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor?: string) => {
      try {
        const res = await socketClient.request<TracePage>("trace:list", { ...(taskId ? { taskId } : { orderId }), limit: PAGE, ...(cursor ? { cursor } : {}) });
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
    [taskId, orderId],
  );

  useEffect(() => {
    if (!allowed || !connected) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of an external resource
    void load();
    const s = socketClient.current;
    const refresh = () => void load();
    s?.on("task:updated", refresh);
    s?.on("delivery:updated", refresh);
    return () => {
      s?.off("task:updated", refresh);
      s?.off("delivery:updated", refresh);
    };
  }, [allowed, connected, load]);

  if (!allowed) return null;
  const title = fr ? "Trace" : "Trace";

  return (
    <DetailGridSection title={title} span={span}>
      <div data-testid="trace-timeline">
        {error ? (
          <p role="alert" className="text-sm text-red-700">{error}</p>
        ) : loading ? (
          <p className="text-sm text-slate-500">{fr ? "Chargement…" : "Loading…"}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-slate-500">{fr ? "Aucun mouvement enregistré pour le moment." : "Nothing recorded yet."}</p>
        ) : (
          <ol className="relative space-y-0">
            {rows.map((r, i) => {
              const link = placeLink(r.lat, r.lng);
              const detail = traceDetail(r, fr);
              const showLeg = !!orderId;
              return (
                <li key={r.id} className="flex gap-4 pb-5 last:pb-0" data-trace-type={r.type}>
                  <div className="flex flex-col items-center">
                    <div className={cn("h-3 w-3 rounded-full ring-4 ring-white", BAD.has(r.type) ? "bg-red-500" : SOFT.has(r.type) ? "bg-slate-300" : "bg-[var(--primary)]")} />
                    {i < rows.length - 1 && <div className="mt-1 w-px flex-1 bg-blue-100" style={{ minHeight: 24 }} />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-slate-900">
                      {traceLabel(r.type, fr)}
                      {showLeg && <span className="font-normal text-slate-500"> · {pickL(LEG_KIND[r.kind as keyof typeof LEG_KIND], fr) || r.kind}</span>}
                    </p>
                    {detail && <p className="text-xs text-slate-500">{detail}</p>}
                    <p className="text-xs text-slate-500">
                      {parcelsText(r.parcelCount, fr)}
                      {r.parcelIds.length > 0 && <span className="break-all font-mono text-[11px]"> · {r.parcelIds.join(" ")}</span>}
                    </p>
                    <p className="flex flex-wrap items-center gap-x-3 text-xs text-slate-400">
                      <span>{fmtDateTime(r.at, fr)}</span>
                      {link && (
                        <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[var(--primary)] hover:underline">
                          <MapPin className="h-3 w-3" />
                          {fr ? "Où était le livreur" : "Where the rider was"}
                        </a>
                      )}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {next && (
          <div className="mt-3">
            <Button
              variant="secondary"
              size="sm"
              disabled={more}
              onClick={() => {
                setMore(true);
                void load(next);
              }}
            >
              {more ? "…" : fr ? "Voir plus" : "Show more"}
            </Button>
          </div>
        )}
      </div>
    </DetailGridSection>
  );
}
