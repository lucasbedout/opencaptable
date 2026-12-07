"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, FileText, Loader2, X } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useBrand } from "@/components/company-brand";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import type { DbPendingChange } from "@/lib/database.types";
import type { TerminationImpact } from "@/lib/allocations";
import { actorLabel, viaLabel } from "@/lib/activity";
import { EMPTY_REFS, formatChange, humanizeChange, humanizeText, type ChangeRefs, type FormattedChange, type ValueFormat } from "@/lib/change-format";
import { formatDateOnly, formatDateTime } from "@/lib/date-only";

interface Preview {
  summary?: string;
  before?: unknown;
  after?: unknown;
  warnings?: string[];
}

type Change = Omit<DbPendingChange, "result"> & { result?: unknown };

const STATUS_STYLE: Record<string, string> = {
  pending: "bg-warning/10 text-warning",
  applied: "bg-success/10 text-success",
  rejected: "bg-muted text-muted-foreground",
  expired: "bg-muted text-muted-foreground",
  failed: "bg-destructive/10 text-destructive",
};


function Diff({ formatted, fmt }: { formatted: FormattedChange; fmt: ValueFormat }) {
  if (!formatted.rows.length && !formatted.tiers) return null;
  return (
    <div className="space-y-3">
      {formatted.rows.length > 0 && (
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="py-1 pr-3 font-medium">Field</th>
              <th className="py-1 pr-3 font-medium">Before</th>
              <th className="py-1 font-medium">After</th>
            </tr>
          </thead>
          <tbody>
            {formatted.rows.map((r, i) => (
              <tr key={`${r.label}-${i}`} className="border-t border-border/50 align-top">
                <td className="py-1 pr-3 text-muted-foreground">{r.label}</td>
                <td className="py-1 pr-3 text-muted-foreground break-words">{r.before ?? "-"}</td>
                <td className={`py-1 break-words ${r.changed ? "text-foreground font-medium" : "text-muted-foreground"}`}>{r.after ?? "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {formatted.tiers && (
        <div className="grid gap-3 md:grid-cols-2">
          {(["before", "after"] as const).map((side) => {
            const tiers = formatted.tiers![side];
            return (
              <div key={side}>
                <p className="text-xs font-medium text-muted-foreground mb-1">Strike tiers {side}</p>
                {!tiers || tiers.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Not recorded</p>
                ) : (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-muted-foreground">
                        <th className="py-1 pr-2 font-medium">Round</th>
                        <th className="py-1 pr-2 font-medium">Strike</th>
                        <th className="py-1 font-medium">Grants before</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tiers.map((t, i) => (
                        <tr key={i} className="border-t border-border/50">
                          <td className="py-1 pr-2">{t.roundName}</td>
                          <td className="py-1 pr-2">{fmt.money(Number(t.strikePrice))}</td>
                          <td className="py-1">{t.beforeDate ? fmt.date(t.beforeDate) : "open (last tier)"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type Dialog =
  | { kind: "apply"; ids: string[] }
  | { kind: "reject"; id: string }
  | null;

interface BulkResult {
  id: string;
  summary: string;
  ok: boolean;
  message: string | null;
}

export function ChangesPanel({ onCountChange, onApplied }: { onCountChange: (n: number) => void; onApplied: () => void }) {
  const brand = useBrand();
  const fmt: ValueFormat = useMemo(
    () => ({
      money: (n: number) => new Intl.NumberFormat(brand.locale, { style: "currency", currency: brand.currency, maximumFractionDigits: 4 }).format(n),
      num: (n: number) => new Intl.NumberFormat(brand.locale).format(n),
      date: (d: string) => formatDateOnly(d, brand.locale),
    }),
    [brand.locale, brand.currency]
  );
  const when = (iso: string | null) => (iso ? formatDateTime(iso, brand.locale) : "");
  const [view, setView] = useState<"pending" | "history">("pending");
  const [changes, setChanges] = useState<Change[]>([]);
  const [refs, setRefs] = useState<ChangeRefs>(EMPTY_REFS);
  const [impacts, setImpacts] = useState<Record<string, TerminationImpact[]>>({});
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [results, setResults] = useState<BulkResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Only the latest request may set the list: a slow "pending" answer must never land in "history".
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const mine = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/admin/changes?status=${view}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Failed to load");
      if (mine !== requestId.current) return;
      const nextRefs: ChangeRefs = { ...EMPTY_REFS, ...(d.refs ?? {}) };
      // Never a bare id on screen: summaries, reasons and notes get names.
      const list = ((d.changes ?? []) as Change[]).map((c) => humanizeChange(c, nextRefs));
      setChanges(list);
      setRefs(nextRefs);
      setImpacts(d.impacts ?? {});
      setSelected((prev) => new Set([...prev].filter((id) => list.some((c) => c.id === id && c.status === "pending"))));
      if (view === "pending") onCountChange(list.length);
    } catch (e) {
      if (mine !== requestId.current) return;
      setChanges([]);
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      if (mine === requestId.current) setLoading(false);
    }
  }, [view, onCountChange]);

  useEffect(() => {
    load();
  }, [load]);

  const byId = useMemo(() => new Map(changes.map((c) => [c.id, c])), [changes]);
  const formatted = useCallback(
    (c: Change) => formatChange({ tool: c.tool, args: c.args, preview: c.preview, impact: impacts[c.id] ?? null }, refs, fmt),
    [impacts, refs, fmt]
  );

  const post = async (body: Record<string, unknown>) => {
    const r = await fetch("/api/admin/changes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "Failed");
    return d as { change?: DbPendingChange };
  };

  /** Apply one by one through the same apply path (each one claimed, re-checked and audited). */
  const applyMany = async (ids: string[]) => {
    setBusy(true);
    setError(null);
    setResults(null);
    const out: BulkResult[] = [];
    let anyApplied = false;
    for (const [i, id] of ids.entries()) {
      const summary = byId.get(id)?.summary ?? "This change";
      setProgress(ids.length > 1 ? `Applying ${i + 1} of ${ids.length}...` : "Applying...");
      try {
        const d = await post({ id, action: "apply" });
        const ok = d.change?.status === "applied";
        anyApplied ||= ok;
        out.push({ id, summary, ok, message: ok ? null : humanizeText(d.change?.decision_note ?? "The change failed", refs) });
      } catch (e) {
        out.push({ id, summary, ok: false, message: humanizeText(e instanceof Error ? e.message : "Failed", refs) });
      }
    }
    setProgress(null);
    setBusy(false);
    setDialog(null);
    setSelected(new Set());
    const failed = out.filter((r) => !r.ok);
    if (ids.length > 1 || failed.length) setResults(out);
    if (anyApplied) onApplied();
    await load();
  };

  const reject = async (id: string) => {
    if (!reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await post({ id, action: "reject", note: reason.trim() });
      setDialog(null);
      setReason("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
      setDialog(null);
    } finally {
      setBusy(false);
    }
  };

  const pending = view === "pending";
  const allSelected = pending && changes.length > 0 && changes.every((c) => selected.has(c.id));
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const dialogChanges = dialog?.kind === "apply" ? dialog.ids.map((id) => byId.get(id)).filter((c): c is Change => !!c) : [];
  const rejecting = dialog?.kind === "reject" ? byId.get(dialog.id) : undefined;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Drafted changes</CardTitle>
        <CardDescription>
          Changes drafted by AI apps you&apos;ve connected. Nothing on the cap table changes until an admin reviews a change
          here and applies it. Pending changes expire after 7 days.
        </CardDescription>
        <div className="flex flex-wrap items-center gap-2 pt-2">
          {(["pending", "history"] as const).map((v) => (
            <Button
              key={v}
              size="sm"
              variant={view === v ? "default" : "outline"}
              onClick={() => {
                setResults(null);
                setOpen(null);
                setView(v);
              }}
            >
              {v === "pending" ? "Pending" : "History"}
            </Button>
          ))}
          {pending && changes.length > 0 && (
            <div className="ml-auto flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(changes.map((c) => c.id)))}
                  aria-label="Select all drafted changes"
                />
                Select all
              </label>
              <Button size="sm" disabled={selected.size === 0 || busy} onClick={() => setDialog({ kind: "apply", ids: [...selected] })}>
                <Check className="h-4 w-4 mr-1" />
                Apply selected ({selected.size})
              </Button>
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {error && <p className="mb-3 text-sm text-destructive">{error}</p>}
        {results && (
          <div className="mb-3 rounded-lg border p-3 text-sm">
            <p className="font-medium">
              {results.filter((r) => r.ok).length} of {results.length} applied
              {results.some((r) => !r.ok) ? ", these failed:" : "."}
            </p>
            {results.some((r) => !r.ok) && (
              <ul className="mt-1 space-y-0.5 text-destructive">
                {results
                  .filter((r) => !r.ok)
                  .map((r) => (
                    <li key={r.id}>
                      {r.summary}: {r.message}
                    </li>
                  ))}
              </ul>
            )}
          </div>
        )}
        {loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : changes.length === 0 ? (
          <div className="py-8 text-center text-sm text-muted-foreground">
            {error
              ? "Could not load the list."
              : pending
                ? "No records yet. When a connected AI app drafts a change, it shows up here for review."
                : "No decided changes yet."}
          </div>
        ) : (
          <div className="divide-y divide-border rounded-lg border">
            {changes.map((c) => {
              const p = (c.preview ?? {}) as Preview;
              const isOpen = open === c.id;
              return (
                <div key={c.id}>
                  <div className="flex items-start gap-2 px-4 py-3 hover:bg-muted/40">
                    {c.status === "pending" && (
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={selected.has(c.id)}
                        onChange={() => toggle(c.id)}
                        aria-label={`Select: ${c.summary}`}
                      />
                    )}
                    <button className="flex-1 min-w-0 text-left flex items-start gap-3" onClick={() => setOpen(isOpen ? null : c.id)}>
                      {isOpen ? <ChevronDown className="h-4 w-4 mt-0.5 shrink-0" /> : <ChevronRight className="h-4 w-4 mt-0.5 shrink-0" />}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-foreground">{c.summary}</p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          Drafted by {actorLabel(c.proposed_by)} {viaLabel(c.proposed_via) ?? ""} · {when(c.created_at)}
                          {c.status === "pending"
                            ? ` · expires ${when(c.expires_at)}`
                            : ` · ${c.status}${c.decided_by && c.status !== "expired" ? ` by ${actorLabel(c.decided_by)}` : ""}${c.decided_at ? ` on ${when(c.decided_at)}` : ""}`}
                        </p>
                        {c.status === "rejected" && c.decision_note && (
                          <p className="text-xs text-muted-foreground mt-0.5">Reason: {c.decision_note}</p>
                        )}
                      </div>
                      <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_STYLE[c.status] ?? ""}`}>{c.status}</span>
                    </button>
                  </div>
                  {isOpen && (
                    <div className="px-4 pb-4 pl-11 space-y-3">
                      {c.reason && (
                        <p className="text-sm">
                          <span className="text-muted-foreground">Agent&apos;s reason: </span>
                          {c.reason}
                        </p>
                      )}
                      {(c.source_document || c.document_id) && (
                        <p className="text-sm flex items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                          {c.document_id ? (
                            <a className="underline" href={`/api/documents/${c.document_id}`} target="_blank" rel="noreferrer">
                              {refs.documents[c.document_id] ?? c.source_document ?? "Open document"}
                            </a>
                          ) : (
                            <span>{c.source_document}</span>
                          )}
                        </p>
                      )}
                      {p.warnings && p.warnings.length > 0 && (
                        <ul className="text-xs text-warning space-y-0.5">
                          {p.warnings.map((w) => (
                            <li key={w}>{w}</li>
                          ))}
                        </ul>
                      )}
                      <Diff formatted={formatted(c)} fmt={fmt} />
                      {c.decision_note && c.status !== "rejected" && <p className="text-sm text-muted-foreground">Note: {c.decision_note}</p>}
                      {c.status === "pending" && (
                        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => {
                              setReason("");
                              setDialog({ kind: "reject", id: c.id });
                            }}
                          >
                            <X className="h-4 w-4 mr-1" />
                            Reject
                          </Button>
                          <Button size="sm" disabled={busy} onClick={() => setDialog({ kind: "apply", ids: [c.id] })}>
                            <Check className="h-4 w-4 mr-1" />
                            Apply
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>

      <ConfirmDialog
        open={dialog?.kind === "apply"}
        title={dialogChanges.length > 1 ? `Apply ${dialogChanges.length} changes?` : "Apply this change?"}
        confirmLabel={progress ?? (dialogChanges.length > 1 ? `Apply ${dialogChanges.length}` : "Apply")}
        busy={busy}
        onCancel={() => setDialog(null)}
        onConfirm={() => dialog?.kind === "apply" && applyMany(dialog.ids)}
      >
        <p>This writes to the cap table. Each change is checked again before it is applied and recorded in Activity.</p>
        {dialogChanges.length === 1 ? (
          <div className="mt-3 space-y-2">
            <p className="font-medium text-foreground">{dialogChanges[0].summary}</p>
            <Diff formatted={formatted(dialogChanges[0])} fmt={fmt} />
          </div>
        ) : (
          <ul className="mt-3 list-disc pl-5 space-y-0.5 text-foreground">
            {dialogChanges.map((c) => (
              <li key={c.id}>{c.summary}</li>
            ))}
          </ul>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog?.kind === "reject"}
        title="Reject this change?"
        confirmLabel="Reject"
        destructive
        busy={busy}
        confirmDisabled={!reason.trim()}
        onCancel={() => setDialog(null)}
        onConfirm={() => dialog?.kind === "reject" && reject(dialog.id)}
      >
        {rejecting && <p className="font-medium text-foreground">{rejecting.summary}</p>}
        <label className="mt-3 block text-xs font-medium text-muted-foreground" htmlFor="reject-reason">
          Reason (required). The agent sees it, and it is kept in History and Activity.
        </label>
        <textarea
          id="reject-reason"
          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
          rows={3}
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. Wrong grant date: the board minutes say March 3"
        />
      </ConfirmDialog>
    </Card>
  );
}
