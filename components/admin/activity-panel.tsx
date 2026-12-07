"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, FileText, Loader2, User, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  actorKind,
  actorLabel,
  describeChange,
  describeDecision,
  mergeActivity,
  viaLabel,
  type AuditEntry,
  type ChangeDecision,
} from "@/lib/activity";

export function ActivityPanel() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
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
        <ul className="divide-y divide-border">
          {mergeActivity(entries, decisions).map((item) => {
            if (item.kind === "decision") {
              const d = item.decision;
              return (
                <li key={item.key} className="py-3 flex gap-3">
                  <div className="mt-0.5 shrink-0 text-muted-foreground">
                    <XCircle className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-foreground">
                      <span className="font-medium">{d.decided_by ? actorLabel(d.decided_by) : "An admin"}</span> {describeDecision(d)}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {new Date(item.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                      {d.decision_note && <span> · {d.status === "rejected" ? "Reason" : "Note"}: {d.decision_note}</span>}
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
                    <span className="font-medium">{actorLabel(e.actor)}</span> {describeChange(e, people)}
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
                    <span>{new Date(e.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
                    {e.reason && <span>· {e.reason}</span>}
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
                          {e.source_document}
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
