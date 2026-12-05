"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, ChevronRight, FileText, Loader2, X } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { DbPendingChange } from "@/lib/database.types";
import { actorLabel, viaLabel } from "@/lib/activity";

interface Preview {
  summary?: string;
  before?: unknown;
  after?: unknown;
  warnings?: string[];
}

const STATUS_STYLE: Record<string, string> = {
  pending: "bg-warning/10 text-warning",
  applied: "bg-success/10 text-success",
  rejected: "bg-muted text-muted-foreground",
  expired: "bg-muted text-muted-foreground",
  failed: "bg-destructive/10 text-destructive",
};

function when(iso: string | null) {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
}

function Diff({ before, after }: { before: unknown; after: unknown }) {
  const b = before && typeof before === "object" && !Array.isArray(before) ? (before as Record<string, unknown>) : null;
  const a = after && typeof after === "object" && !Array.isArray(after) ? (after as Record<string, unknown>) : null;
  if (!a && !b) return null;
  if (Array.isArray(before) || Array.isArray(after) || !a) {
    return (
      <pre className="text-xs bg-muted/50 rounded-lg p-3 overflow-auto max-h-64">{JSON.stringify({ before, after }, null, 2)}</pre>
    );
  }
  const keys = Object.keys(a).filter((k) => !["updated_by", "changed_via", "approved_by", "change_reason"].includes(k));
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="text-left text-muted-foreground">
          <th className="py-1 pr-3 font-medium">Field</th>
          <th className="py-1 pr-3 font-medium">Before</th>
          <th className="py-1 font-medium">After</th>
        </tr>
      </thead>
      <tbody>
        {keys.map((k) => {
          const bv = b ? JSON.stringify(b[k] ?? null) : "";
          const av = JSON.stringify(a[k] ?? null);
          return (
            <tr key={k} className="border-t border-border/50 align-top">
              <td className="py-1 pr-3 font-mono">{k}</td>
              <td className="py-1 pr-3 font-mono text-muted-foreground break-all">{b ? bv : "-"}</td>
              <td className={`py-1 font-mono break-all ${bv !== av ? "text-foreground font-medium" : "text-muted-foreground"}`}>{av}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function ChangesPanel({ onCountChange, onApplied }: { onCountChange: (n: number) => void; onApplied: () => void }) {
  const [view, setView] = useState<"pending" | "history">("pending");
  const [changes, setChanges] = useState<DbPendingChange[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/admin/changes?status=${view}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Failed to load");
      setChanges(d.changes ?? []);
      if (view === "pending") onCountChange((d.changes ?? []).length);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [view, onCountChange]);

  useEffect(() => {
    load();
  }, [load]);

  const decide = async (id: string, action: "apply" | "reject") => {
    setBusy(id);
    setError(null);
    try {
      const r = await fetch("/api/admin/changes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action, note: notes[id] ?? null }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Failed");
      if (d.change?.status === "failed") setError(`Not applied: ${d.change.decision_note ?? "the change failed"}`);
      if (d.change?.status === "applied") onApplied();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Drafted changes</CardTitle>
        <CardDescription>
          Changes drafted by AI apps you&apos;ve connected. Nothing on the cap table changes until an admin reviews a change
          here and applies it. Pending changes expire after 7 days.
        </CardDescription>
        <div className="flex gap-2 pt-2">
          {(["pending", "history"] as const).map((v) => (
            <Button key={v} size="sm" variant={view === v ? "default" : "outline"} onClick={() => setView(v)}>
              {v === "pending" ? "Pending" : "History"}
            </Button>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        {error && <p className="mb-3 text-sm text-destructive">{error}</p>}
        {loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : changes.length === 0 ? (
          <div className="py-8 text-center text-sm text-muted-foreground">
            {view === "pending"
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
                  <button
                    className="w-full text-left px-4 py-3 flex items-start gap-3 hover:bg-muted/40"
                    onClick={() => setOpen(isOpen ? null : c.id)}
                  >
                    {isOpen ? <ChevronDown className="h-4 w-4 mt-0.5 shrink-0" /> : <ChevronRight className="h-4 w-4 mt-0.5 shrink-0" />}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-foreground">{c.summary}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Drafted by {actorLabel(c.proposed_by)} {viaLabel(c.proposed_via) ?? ""} · {when(c.created_at)}
                        {c.status === "pending" ? ` · expires ${when(c.expires_at)}` : ` · ${c.status} by ${c.decided_by ? actorLabel(c.decided_by) : "?"}`}
                      </p>
                    </div>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_STYLE[c.status] ?? ""}`}>{c.status}</span>
                  </button>
                  {isOpen && (
                    <div className="px-4 pb-4 pl-11 space-y-3">
                      {c.reason && (
                        <p className="text-sm">
                          <span className="text-muted-foreground">Reason: </span>
                          {c.reason}
                        </p>
                      )}
                      {(c.source_document || c.document_id) && (
                        <p className="text-sm flex items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                          {c.document_id ? (
                            <a className="underline" href={`/api/documents/${c.document_id}`} target="_blank" rel="noreferrer">
                              {c.source_document ?? "Open document"}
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
                      <Diff before={p.before} after={p.after} />
                      {c.decision_note && <p className="text-sm text-muted-foreground">Note: {c.decision_note}</p>}
                      {c.status === "pending" && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <input
                            className="flex-1 min-w-48 rounded-md border border-input bg-background px-3 py-1.5 text-sm"
                            placeholder="Note for the agent (optional, shown on reject)"
                            value={notes[c.id] ?? ""}
                            onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })}
                          />
                          <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => decide(c.id, "reject")}>
                            <X className="h-4 w-4 mr-1" />
                            Reject
                          </Button>
                          <Button size="sm" disabled={busy === c.id} onClick={() => decide(c.id, "apply")}>
                            {busy === c.id ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Check className="h-4 w-4 mr-1" />}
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
    </Card>
  );
}
