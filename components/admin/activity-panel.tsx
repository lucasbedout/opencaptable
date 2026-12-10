"use client";

import { InfoHint } from "@/components/ui/info-hint";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Bot, ChevronRight, FileText, Loader2, User, XCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useBrand } from "@/components/company-brand";
import {
  actorKind,
  actorLabel,
  changeBatchLabel,
  describeChange,
  describeDecision,
  mergeActivity,
  systemChangeCount,
  viaLabel,
  type AuditEntry,
  type ChangeDecision,
} from "@/lib/activity";
import { formatTimestamp } from "@/lib/date-only";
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

  // One row per change. Consecutive changes that read the same (same actor, sentence, reason,
  // channel and day) fold into one row with a count; their sources are listed when it is opened.
  type Source = { documentId: string | null; label: string };
  type Row = {
    key: string;
    at: string;
    day: string;
    icon: "agent" | "person" | "rejected";
    actor: string;
    sentence: string;
    /** What a run of similar changes is called, when this kind of change folds. */
    batch: string | null;
    /** Each change of a folded run, when they do not all read the same. */
    items: { at: string; sentence: string }[];
    reason: string;
    reasonLabel: string;
    via: string | null;
    approvedBy: string | null;
    sources: Source[];
    count: number;
  };
  const rows: Row[] = [];
  for (const item of mergeActivity(entries, decisions, { showSystem })) {
    let row: Row;
    if (item.kind === "decision") {
      const d = item.decision;
      row = {
        key: item.key,
        at: item.at,
        day: formatTimestamp(item.at, locale),
        icon: "rejected",
        actor: d.decided_by ? actorLabel(d.decided_by) : "An admin",
        sentence: text(describeDecision(d)),
        batch: null,
        items: [],
        reason: text(d.decision_note),
        reasonLabel: d.status === "rejected" ? "Reason" : "Note",
        via: null,
        approvedBy: null,
        sources: [],
        count: 1,
      };
    } else {
      const e = item.entry;
      const source: Source | null = e.document_id
        ? { documentId: e.document_id, label: docs[e.document_id] ?? "Document" }
        : e.source_document
          ? { documentId: null, label: text(e.source_document) }
          : null;
      row = {
        key: item.key,
        at: e.created_at,
        day: formatTimestamp(e.created_at, locale),
        icon: actorKind(e.actor) === "agent" ? "agent" : "person",
        actor: actorLabel(e.actor),
        sentence: text(describeChange(e, people, locale)),
        batch: changeBatchLabel(e),
        items: [],
        reason: text(e.reason),
        reasonLabel: "Reason",
        via: viaLabel(e.via),
        approvedBy: e.approved_by ? actorLabel(e.approved_by) : null,
        sources: source ? [source] : [],
        count: 1,
      };
    }
    const last = rows[rows.length - 1];
    const same =
      last &&
      last.icon !== "rejected" &&
      row.icon !== "rejected" &&
      last.day === row.day &&
      last.actor === row.actor &&
      (last.batch ? last.batch === row.batch : last.sentence === row.sentence) &&
      last.reason === row.reason &&
      last.via === row.via &&
      last.approvedBy === row.approvedBy;
    if (same) {
      if (last.items.length === 0) last.items.push({ at: last.at, sentence: last.sentence });
      last.items.push({ at: row.at, sentence: row.sentence });
      last.count += 1;
      for (const src of row.sources) if (!last.sources.some((x) => x.label === src.label && x.documentId === src.documentId)) last.sources.push(src);
    } else {
      rows.push(row);
    }
  }
  // A folded run shows its batch name unless every change in it reads the same.
  const folded = (row: Row) => row.batch !== null && row.items.some((x) => x.sentence !== row.sentence);
  const time = (at: string) => new Intl.DateTimeFormat(locale ?? undefined, { timeStyle: "short" }).format(new Date(at));
  const days: { day: string; rows: Row[] }[] = [];
  for (const row of rows) {
    const group = days[days.length - 1];
    if (group && group.day === row.day) group.rows.push(row);
    else days.push({ day: row.day, rows: [row] });
  }
  const detail = (label: string, value: ReactNode) => (
    <div className="flex gap-3">
      <dt className="w-24 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1">{value}</dd>
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">Activity <InfoHint text="Who made each change, how, and on which document. This log cannot be edited or deleted." /></CardTitle>
      </CardHeader>
      <CardContent>
        {error && <p className="mb-3 text-sm text-destructive">{error}</p>}
        {(systemCount > 0 || showSystem) && (
          <label className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} />
            Show system changes{systemCount > 0 ? ` (${systemCount})` : ""}
            <InfoHint text="Database maintenance done outside the app" />
          </label>
        )}
        {days.map((group) => (
          <section key={group.day} className="mb-4 last:mb-0">
            <h3 className="mb-1 text-xs font-medium text-muted-foreground">{group.day}</h3>
            <ul className="divide-y divide-border">
              {group.rows.map((row) => {
                const hasDetail = Boolean(row.reason || row.via || row.approvedBy || row.sources.length);
                const line = (
                  <>
                    <span className="w-16 shrink-0 text-xs tabular-nums text-muted-foreground">{time(row.at)}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {row.icon === "agent" ? <Bot className="h-4 w-4" /> : row.icon === "rejected" ? <XCircle className="h-4 w-4" /> : <User className="h-4 w-4" />}
                    </span>
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="font-medium">{row.actor}</span> {folded(row) ? row.batch : row.sentence}
                    </span>
                    {row.count > 1 && <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">×{row.count}</span>}
                  </>
                );
                if (!hasDetail) {
                  return (
                    <li key={row.key} className="flex items-center gap-3 py-2 pl-7">
                      {line}
                    </li>
                  );
                }
                return (
                  <li key={row.key}>
                    <details className="group">
                      <summary className="flex cursor-pointer list-none items-center gap-3 py-2 hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
                        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                        {line}
                      </summary>
                      <dl className="space-y-1 pb-3 pl-[6.25rem] text-xs">
                        {folded(row) &&
                          detail(
                            "Changes",
                            <ul className="max-h-64 space-y-0.5 overflow-y-auto">
                              {row.items.map((x, i) => (
                                <li key={i}>{x.sentence}</li>
                              ))}
                            </ul>,
                          )}
                        {row.reason && detail(row.reasonLabel, row.reason)}
                        {row.sources.length > 0 &&
                          detail(
                            row.sources.length > 1 ? "Sources" : "Source",
                            <ul className="max-h-64 space-y-0.5 overflow-y-auto">
                              {row.sources.map((src, i) => (
                                <li key={i} className="flex items-start gap-1">
                                  <FileText className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />
                                  {src.documentId ? (
                                    <a className="underline" href={`/api/documents/${src.documentId}`} target="_blank" rel="noreferrer">
                                      {src.label}
                                    </a>
                                  ) : (
                                    <span>{src.label}</span>
                                  )}
                                </li>
                              ))}
                            </ul>,
                          )}
                        {row.via && detail("Channel", row.via.replace(/^(via|from) (the )?/, "").replace(/^./, (c) => c.toUpperCase()))}
                        {row.approvedBy && detail("Approved by", row.approvedBy)}
                      </dl>
                    </details>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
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
