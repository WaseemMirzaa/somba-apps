"use client";

import { useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { OpsError } from "@/components/warehouse/ops-state";
import { useLocale } from "@/context/locale-context";
import { useToast } from "@/context/toast-context";
import { useOpsPath } from "@/lib/ops-path";
import { boxesText, bagState, distanceFromText, kmText, readySince, ruleNote, seenText, shiftText, suggestionRow } from "@/lib/return-trip";
import { deskActions, useHubScope } from "@/lib/warehouse";
import { errorMessage } from "@/lib/warehouse-live";
import { usePickupSuggestions } from "@/lib/warehouse-ops";

/**
 * "Suggested pickups": the ready seller pickups near each rider on shift who has room in their bag. The warehouse decides: one click
 * gives the pickup to that rider with the same assign action the desk always uses (the rider is told; they never pick from a pool).
 * `riderId` limits it to one rider (their page); without it every rider with something near is listed. Hidden for operators, who
 * scan and do not assign.
 */
export function SuggestedPickups({ riderId, compact = false }: { riderId?: string; compact?: boolean }) {
  const { locale } = useLocale();
  const fr = locale === "fr";
  const { toast } = useToast();
  const ops = useOpsPath();
  const { canAssign, isAdmin, effectiveHubId } = useHubScope();
  const allowed = canAssign || isAdmin;
  const q = usePickupSuggestions({ riderId, enabled: allowed });
  const [busyTask, setBusyTask] = useState<string | null>(null);

  if (!allowed) return null;
  if (isAdmin && !effectiveHubId && !riderId) return null; // an admin names a warehouse first (the hub bar)

  const title = fr ? "Enlèvements suggérés" : "Suggested pickups";
  const data = q.data;
  const riders = data?.riders.filter((r) => r.pickups.length > 0) ?? [];

  async function give(taskId: string, rId: string, ref: string, name: string) {
    if (busyTask) return;
    setBusyTask(taskId);
    try {
      await deskActions.assign(taskId, rId);
      toast(fr ? `${ref} confié à ${name}` : `${ref} given to ${name}`);
      void q.reload();
    } catch (e) {
      toast(errorMessage(e), "error");
      void q.reload();
    } finally {
      setBusyTask(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-semibold text-slate-900">{title}</h2>
          {riders.length > 0 && <Badge variant="info">{riders.reduce((n, r) => n + r.pickups.length, 0)}</Badge>}
        </div>
        {data && <p className="text-xs text-slate-500">{ruleNote(data, fr)}</p>}
      </CardHeader>
      <CardContent>
        {q.error && <OpsError message={q.error} onRetry={() => void q.reload()} />}
        {!data && !q.error ? (
          <p role="status" className="py-2 text-sm text-slate-500">{fr ? "Chargement…" : "Loading…"}</p>
        ) : riders.length === 0 ? (
          <p className="py-2 text-sm text-slate-500" data-testid="no-suggestions">
            {fr ? "Aucun enlèvement prêt près d'un livreur en service pour le moment." : "No ready pickup is near a rider on shift right now."}
          </p>
        ) : (
          <ul className={compact ? "space-y-3" : "space-y-4"} data-testid="suggested-pickups">
            {riders.map((r) => (
              <li key={r.riderId} className="rounded-xl border border-[var(--border)] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={ops(`/riders/${r.riderId}`)} className="font-medium text-[var(--primary)] hover:underline">{r.riderName}</Link>
                  <Badge variant={r.shift === "on" ? "success" : "default"}>{shiftText(r.shift, fr)}</Badge>
                  <Badge variant={bagState(r.bagLoad, r.bagCapacity) === "tight" ? "warning" : "default"}>{fr ? "Sac" : "Bag"} {r.bag}</Badge>
                  <span className="text-xs text-slate-500">{fr ? "Vu" : "Seen"} {seenText(r.lastSeenSeconds, fr)}</span>
                </div>
                <ul className="mt-2 divide-y divide-[var(--border)]">
                  {r.pickups.map((p) => {
                    const row = suggestionRow(p, fr);
                    return (
                    <li key={p.taskId} className="flex flex-wrap items-center gap-3 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-900">
                          <Link href={ops(`/tasks/${p.taskId}`)} className="hover:underline">{row.title}</Link>
                          {row.reference && <span className="ml-2 text-xs font-normal text-slate-500">{row.reference}</span>}
                        </p>
                        {row.subtitle && <p className="truncate text-xs text-slate-600" data-testid="pickup-address">{row.subtitle}</p>}
                        <p className="text-xs text-slate-500">
                          {kmText(p.km, fr)} {distanceFromText(p.from, fr)} · {boxesText(p.boxes, fr)} · {readySince(row.readyAt, fr)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void give(p.taskId, r.riderId, p.orderReference, r.riderName)}
                        disabled={busyTask !== null}
                        className="btn-primary rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-60"
                      >
                        {busyTask === p.taskId ? "…" : fr ? "Assigner" : "Assign"}
                      </button>
                    </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
