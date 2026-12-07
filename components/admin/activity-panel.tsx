"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, FileText, Loader2, User, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useBrand } from "@/components/company-brand";
import {
  actorKind,
  actorLabel,
  describeChange,
  describeDecision,
  mergeActivity,
  systemChangeCount,
  viaLabel,
  type AuditEntry,
  type ChangeDecision,
} from "@/lib/activity";
import { formatDateTime } from "@/lib/date-only";
import { humanizeIds } from "@/lib/id-labels";

export function ActivityPanel() {
  const { locale } = useBrand();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  // Writes made outside the app (migrations, maintenance): hidden unless asked for.
  const [showSystem, setShowSystem] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const [decisions, setDecisions] = useState<ChangeDecision[]>([]);
  const [people, setPeople] = useState<Record<string, string>>({});
  const [docs, setDocs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (before?: AuditEntry) => {
    setLoading(true);
    try {
      const qs = before ? `?before=${before.id}&beforeAt=${encodeURIComponent(before.created_at)}` : "";
      const r = await fetch(`/api/admin/activity${qs}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Failed to load");
      setEntries((prev) => (before ? [...prev, ...d.entries] : d.entries));
      setDecisions((prev) => {
        const next = before ? [...prev, ...(d.decisions ?? [])] : d.decisions ?? [];
        return next.filter((x: ChangeDecision, i: number, all: ChangeDecision[]) => all.findIndex((y) => y.id === x.id) === i);
      });
      setPeople((prev) => ({ ...prev, ...d.people }));
      setDocs((prev) => ({ ...prev, ...d.documents }));
      setNames((prev) => ({ ...prev, ...(d.names ?? {}) }));
      setMore(d.entries.length === 100);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Never a bare id on screen: reasons, summaries and notes get names (or "unknown item #...").
  const text = (t: string | null | undefined) => (t ? humanizeIds(t, people, docs, names) : "");
  const systemCount = systemChangeCount(entries);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Activity</CardTitle>
        <CardDescription>
          Every change to grants, holders, company facts and documents: who made it, how, and on which document. Rejected
          drafts show who rejected them and why. This log cannot be edited or deleted.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error && <p className="mb-3 text-sm text-destructive">{error}</p>}
        {(systemCount > 0 || showSystem) && (
          <label className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} />
            Show system changes{systemCount > 0 ? ` (${systemCount} hidden in this list)` : ""}: database maintenance done outside the app
          </label>
        )}
        <ul className="divide-y divide-border">
          {mergeActivity(entries, decisions, { showSystem }).map((item) => {
            if (item.kind === "decision") {
              const d = item.decision;
              return (
                <li key={item.key} className="py-3 flex gap-3">
                  <div className="mt-0.5 shrink-0 text-muted-foreground">
                    <XCircle className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-foreground">
                      <span className="font-medium">{d.decided_by ? actorLabel(d.decided_by) : "An admin"}</span> {text(describeDecision(d))}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {formatDateTime(item.at, locale)}
                      {d.decision_note && <span> · {d.status === "rejected" ? "Reason" : "Note"}: {text(d.decision_note)}</span>}
                    </p>
                  </div>
                </li>
              );
            }
            const e = item.entry;
            const kind = actorKind(e.actor);
            const via = viaLabel(e.via);
            return (
              <li key={item.key} className="py-3 flex gap-3">
                <div className="mt-0.5 shrink-0 text-muted-foreground">
                  {kind === "agent" ? <Bot className="h-4 w-4" /> : <User className="h-4 w-4" />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-foreground">
                    <span className="font-medium">{actorLabel(e.actor)}</span> {text(describeChange(e, people, locale))}
                    {via && (
                      <span
                        className={`ml-2 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] ${
                          e.via?.startsWith("mcp:") ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {via}
                      </span>
                    )}
                    {e.approved_by && (
                      <span className="ml-2 inline-flex items-center rounded-full bg-success/10 text-success px-2 py-0.5 text-[11px]">
                        approved by {actorLabel(e.approved_by)}
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2">
                    <span>{formatDateTime(e.created_at, locale)}</span>
                    {e.reason && <span>· {text(e.reason)}</span>}
                    {e.document_id ? (
                      <a
                        className="inline-flex items-center gap-1 underline"
                        href={`/api/documents/${e.document_id}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <FileText className="h-3 w-3" />
                        {docs[e.document_id] ?? "Document"}
                      </a>
                    ) : (
                      e.source_document && (
                        <span className="inline-flex items-center gap-1">
                          <FileText className="h-3 w-3" />
                          {text(e.source_document)}
                        </span>
                      )
                    )}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
        {loading && (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        )}
        {!loading && more && entries.length > 0 && (
          <div className="flex justify-center pt-3">
            <Button variant="outline" size="sm" onClick={() => load(entries[entries.length - 1])}>
              Load older
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
