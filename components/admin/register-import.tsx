"use client";

// Admin: migrate a register from a spreadsheet export (Equify or any file with the same content).
// 1. Inspect: the files are parsed on the server, nothing is kept; check each sheet's role and columns.
// 2. Stage: an encrypted copy and one staged row per spreadsheet row, as a batch to review.
// 3. Review: decide every open problem (ambiguous holders, unknown instruments, incomplete movements,
//    differences with the source's cap table). Every problem names its file, sheet and row.
// 4. Publish: the whole batch in one database transaction, or nothing.
// No AI is involved at any step. No figure lives in this bundle: everything is fetched at run time.
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FIELDS, ROLES, ROLE_LABELS, type Role, type SheetMapping } from "@/lib/register/import/layout";
import type { Plan, Problem, Resolution, RowRef } from "@/lib/register/import/plan";

type SheetSummary = { name: string; headers: string[]; header_row: number; rows: number; mapping: SheetMapping; mapping_from: string; missing: string[] };
type Inspection = { files: { name: string; sha256: string; sheets: SheetSummary[]; already_in_batch: string | null }[]; rows: number; by_role: Record<Role, number> };
type BatchRow = { id: string; status: string; label: string | null; created_at: string; created_by: string; published_at: string | null; publish_result: { first_operation: number | null; last_operation: number | null } | null; staging_expires_at: string; purged_at: string | null; last_error: string | null };
type Review = {
  batch: { id: string; status: string; as_of: string | null; last_error: string | null; staging_expires_at: string; resolutions: Record<string, Resolution> };
  files: { file_index: number; file_name: string; sha256: string; document_id: string | null }[];
  plan: Plan | null;
};

const num = (n: number) => n.toLocaleString("fr-FR");
const URL_ = "/api/admin/register/import";

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch(URL_, body instanceof FormData ? { method: "POST", body } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
  return d as T;
}

export function RegisterImport({ onPublished }: { onPublished: () => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [mappings, setMappings] = useState<Record<number, Record<string, SheetMapping>>>({});
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadBatches = useCallback(async () => {
    try {
      const r = await fetch(URL_);
      const d = await r.json();
      if (r.ok) setBatches(d.batches);
    } catch {
      /* the list is a convenience */
    }
  }, []);
  useEffect(() => {
    loadBatches();
  }, [loadBatches]);

  const run = async <T,>(f: () => Promise<T>, done?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await f();
      if (done) setNotice(done);
      return r;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const form = (action: string) => {
    const f = new FormData();
    f.set("action", action);
    for (const file of files) f.append("files", file);
    f.set("mappings", JSON.stringify(mappings));
    return f;
  };

  const inspect = () => run(async () => setInspection((await post<{ inspection: Inspection }>(form("inspect"))).inspection));
  const stage = () =>
    run(async () => {
      const { batch_id } = await post<{ batch_id: string }>(form("stage"));
      setInspection(null);
      setFiles([]);
      setMappings({});
      await open(batch_id);
      await loadBatches();
    }, "Staged. Review the problems below; nothing is in the register yet.");
  const open = async (id: string) => {
    const r = await fetch(`${URL_}?batch=${id}`);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "Failed");
    setReview(d.review);
  };
  const decideOn = (key: string, resolution: Resolution | null) =>
    run(async () => setReview((await post<{ review: Review }>({ action: "decide", batch: review!.batch.id, key, resolution })).review));
  const publish = () =>
    run(async () => {
      const { result } = await post<{ result: { created: Record<string, number>; first_operation: number | null; last_operation: number | null; duplicate: boolean } }>({ action: "publish", batch: review!.batch.id });
      await open(review!.batch.id);
      await loadBatches();
      onPublished();
      const c = result.created;
      setNotice(
        `Published: ${c.accounts} accounts, ${c.classes} classes, ${c.pools} pools, ${c.operations} operations` +
          (result.first_operation ? ` (no. ${result.first_operation} to ${result.last_operation})` : "") +
          (c.operations_already_posted ? `, ${c.operations_already_posted} already in the register` : "") +
          ". The original file is kept as an admin-only document."
      );
    });

  const setRole = (fi: number, s: SheetSummary, role: Role | "ignore") =>
    setMappings((m) => ({ ...m, [fi]: { ...(m[fi] ?? {}), [s.name]: { role, columns: role === s.mapping.role ? s.mapping.columns : {} } } }));
  const setColumn = (fi: number, s: SheetSummary, field: string, col: string) =>
    setMappings((m) => {
      const cur = m[fi]?.[s.name] ?? s.mapping;
      const columns = { ...cur.columns };
      if (col === "") delete columns[field];
      else columns[field] = Number(col);
      return { ...m, [fi]: { ...(m[fi] ?? {}), [s.name]: { role: cur.role, columns } } };
    });

  const where = (r: RowRef) => `${review?.files[r.file]?.file_name ?? `file ${r.file + 1}`} › ${r.sheet} › row ${r.row}`;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Import a register (Equify export or spreadsheet)</CardTitle>
        <CardDescription>
          .xlsx or .csv, read on the server without AI. Staged files are kept encrypted and expire; nothing reaches the register until you publish, and
          then everything is written at once or not at all. Column names are matched exactly; check the mapping before staging.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {error && <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/5 p-3 text-destructive">{error}</p>}
        {notice && <p role="status" className="rounded-md border border-success/50 bg-success/5 p-3">{notice}</p>}

        <div className="flex flex-wrap items-center gap-2">
          <Input type="file" accept=".xlsx,.csv" multiple aria-label="Register files" className="max-w-sm" onChange={(e) => { setFiles(Array.from(e.target.files ?? [])); setInspection(null); setMappings({}); }} />
          <Button size="sm" variant="outline" disabled={!files.length || busy} onClick={inspect}>Check mapping</Button>
          <Button size="sm" disabled={!inspection || busy} onClick={stage}>Stage for review</Button>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
        </div>

        {inspection && (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              {num(inspection.rows)} rows recognized: {ROLES.map((r) => `${inspection.by_role[r] ?? 0} ${ROLE_LABELS[r].toLowerCase()}`).join(", ")}.
            </p>
            {inspection.files.map((f, fi) => (
              <div key={fi} className="rounded-md border p-3">
                <div className="font-medium">{f.name}</div>
                {f.already_in_batch && <p className="text-destructive">Already in import batch {f.already_in_batch}: staging it again is refused.</p>}
                {f.sheets.map((s) => {
                  const m = mappings[fi]?.[s.name] ?? s.mapping;
                  return (
                    <div key={s.name} className="mt-2 border-t pt-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono">{s.name}</span>
                        <span className="text-xs text-muted-foreground">header row {s.header_row}, {s.rows} rows, mapping: {mappings[fi]?.[s.name] ? "yours" : s.mapping_from === "saved" ? "saved earlier" : "guessed"}</span>
                        <select aria-label={`Role of ${s.name}`} className="h-8 rounded-md border bg-background px-2" value={m.role} onChange={(e) => setRole(fi, s, e.target.value as Role | "ignore")}>
                          <option value="ignore">Ignore this sheet</option>
                          {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                        </select>
                      </div>
                      {m.role !== "ignore" && (
                        <div className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
                          {FIELDS[m.role].map((fd) => (
                            <label key={fd.key} className="flex items-center justify-between gap-2 text-xs">
                              <span>{fd.label}{fd.required ? " *" : ""}</span>
                              <select aria-label={`${s.name} ${fd.label}`} className="h-7 max-w-[12rem] rounded-md border bg-background px-1" value={m.columns[fd.key] ?? ""} onChange={(e) => setColumn(fi, s, fd.key, e.target.value)}>
                                <option value="">(none)</option>
                                {s.headers.map((h, i) => <option key={i} value={i}>{h || `column ${i + 1}`}</option>)}
                              </select>
                            </label>
                          ))}
                        </div>
                      )}
                      {s.missing.length > 0 && !mappings[fi]?.[s.name] && <p className="text-xs text-destructive">Missing: {s.missing.join(", ")}. This sheet is not staged until they are mapped.</p>}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}

        {review && <ReviewView review={review} where={where} busy={busy} decide={decideOn} publish={publish} setAsOf={(date) => run(async () => setReview((await post<{ review: Review }>({ action: "as_of", batch: review.batch.id, date })).review))} abandon={() => run(async () => { await post({ action: "abandon", batch: review.batch.id }); setReview(null); await loadBatches(); }, "Batch abandoned; its files can be staged again.")} />}

        {batches.length > 0 && (
          <div>
            <div className="mb-1 text-xs text-muted-foreground">Imports</div>
            <table className="w-full text-xs">
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id} className="border-t">
                    <td className="p-1">{b.created_at.slice(0, 16).replace("T", " ")}</td>
                    <td className="p-1">{b.status}{b.purged_at ? " (staging purged)" : ""}</td>
                    <td className="p-1">{b.publish_result?.first_operation ? `operations no. ${b.publish_result.first_operation}–${b.publish_result.last_operation}` : b.last_error ? `last attempt failed` : ""}</td>
                    <td className="p-1">{b.created_by}</td>
                    <td className="p-1 text-right"><Button size="sm" variant="ghost" onClick={() => run(() => open(b.id))}>Open</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ReviewView({ review, where, busy, decide, publish, setAsOf, abandon }: {
  review: Review;
  where: (r: RowRef) => string;
  busy: boolean;
  decide: (key: string, r: Resolution | null) => void;
  publish: () => void;
  setAsOf: (date: string | null) => void;
  abandon: () => void;
}) {
  const p = review.plan;
  if (!p) {
    return (
      <div className="rounded-md border p-3">
        Batch {review.batch.status}.{" "}
        {review.files.map((f) => <span key={f.file_index}>{f.file_name} (sha-256 {f.sha256.slice(0, 12)}…{f.document_id ? ", original kept" : ""}) </span>)}
      </div>
    );
  }
  const label = (id: string | undefined) => (id ? p.labels[id] ?? id : "");
  return (
    <div className="space-y-3 rounded-md border p-3">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <div className="font-medium">Review</div>
          <div className="text-xs text-muted-foreground">
            To create: {p.accounts.length} account(s), {p.classes.length} class(es), {p.pools.length} pool(s), {p.authorizations.length} authorization(s), {p.operations.length} operation(s).
            Already in the register: {p.already.accounts} accounts, {p.already.classes} classes, {p.already.operations} operations. Excluded rows: {p.excluded_rows}.
            Staging expires {review.batch.staging_expires_at.slice(0, 10)}.
          </div>
        </div>
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">Compare on</span>
          <Input key={p.as_of ?? ""} type="date" className="h-8 w-40" defaultValue={review.batch.as_of ?? p.as_of ?? ""} onBlur={(e) => setAsOf(e.target.value || null)} aria-label="Reconciliation date" />
        </label>
      </div>
      {review.batch.last_error && <p className="text-destructive">Last publish attempt wrote nothing: {review.batch.last_error}</p>}

      {p.preview && (
        <div className="text-xs">
          After publishing, on {p.preview.date}: {num(p.preview.issued_shares)} shares issued, {num(p.preview.fully_diluted)} fully diluted
          {p.preview.undetermined.length ? ` (plus ${p.preview.undetermined.map((u) => `${num(u.quantity)} ${u.code}`).join(", ")} undetermined)` : ""}.{" "}
          {p.preview.classes.filter((c) => c.quantity !== 0).map((c) => `${c.code} ${num(c.quantity)}`).join(" · ")}
        </div>
      )}

      {p.problems.length === 0 ? (
        <p className="text-success">No open problem.</p>
      ) : (
        <ul className="space-y-2">
          {p.problems.map((pb) => <ProblemItem key={pb.key} pb={pb} where={where} decide={decide} busy={busy} />)}
        </ul>
      )}

      {p.differences.length > 0 && (
        <table className="w-full text-xs">
          <thead className="text-left text-muted-foreground">
            <tr><th className="p-1">Difference</th><th className="p-1">Holder / pool</th><th className="p-1">Class</th><th className="p-1 text-right">Source</th><th className="p-1 text-right">Register</th></tr>
          </thead>
          <tbody>
            {p.differences.map((d, i) => (
              <tr key={i} className="border-t">
                <td className="p-1">{d.scope}{d.measure ? ` (${d.measure})` : ""}</td>
                <td className="p-1">{d.account_label ?? d.pool ?? ""}</td>
                <td className="p-1">{d.class_code ?? ""}</td>
                <td className="p-1 text-right font-mono">{num(d.declared)}</td>
                <td className="p-1 text-right font-mono">{num(d.computed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {p.notices.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary>{p.notices.length} note{p.notices.length > 1 ? "s" : ""} (no decision needed)</summary>
          <ul className="list-disc pl-4">{p.notices.map((n, i) => <li key={i}>{n.message}{n.rows.length ? ` (${n.rows.map(where).join("; ")})` : ""}</li>)}</ul>
        </details>
      )}

      <details className="text-xs">
        <summary>Operations to post ({p.operations.length})</summary>
        <table className="w-full">
          <tbody>
            {p.operations.map((o) => (
              <tr key={o.source_id} className="border-t align-top">
                <td className="p-1 whitespace-nowrap">{String(o.op.effective_date)}</td>
                <td className="p-1">{String(o.op.kind)}</td>
                <td className="p-1">{o.lines.map((l, i) => <div key={i}>{label(l.account_id)}: {l.quantity > 0 ? "+" : ""}{num(l.quantity)} {label(l.security_class_id)}</div>)}</td>
                <td className="p-1 text-muted-foreground">{String(o.op.source_document ?? "")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>

      <div className="flex gap-2">
        <Button size="sm" disabled={busy || p.blocking > 0} onClick={publish}>
          {p.blocking > 0 ? `${p.blocking} decision${p.blocking > 1 ? "s" : ""} needed` : "Publish to the register"}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={abandon}>Abandon</Button>
      </div>
    </div>
  );
}

function ProblemItem({ pb, where, decide, busy }: { pb: Problem; where: (r: RowRef) => string; decide: (key: string, r: Resolution | null) => void; busy: boolean }) {
  const [pick, setPick] = useState("");
  const [reason, setReason] = useState("");
  return (
    <li className={`rounded-md border p-2 ${pb.blocking ? "border-destructive/50" : "border-success/50"}`}>
      <div>
        <span className="mr-2 rounded bg-muted px-1 text-xs">{pb.kind.replace(/_/g, " ")}</span>
        {pb.message}
      </div>
      {pb.rows.length > 0 && <div className="text-xs text-muted-foreground">{pb.rows.slice(0, 5).map(where).join("; ")}{pb.rows.length > 5 ? ` and ${pb.rows.length - 5} more` : ""}</div>}
      {pb.resolution ? (
        <div className="mt-1 flex items-center gap-2 text-xs">
          Decided: {pb.resolution.action}
          {"id" in pb.resolution ? ` ${pb.candidates?.find((c) => c.id === (pb.resolution as { id: string }).id)?.label ?? ""}` : ""}
          {"kind" in pb.resolution ? ` ${pb.resolution.kind}` : ""}
          {"reason" in pb.resolution ? ` (${pb.resolution.reason})` : ""}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide(pb.key, null)}>Undo</Button>
        </div>
      ) : (
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
          {pb.options.includes("create") && <Button size="sm" variant="outline" disabled={busy} onClick={() => decide(pb.key, { action: "create" })}>New account</Button>}
          {(pb.options.includes("use") || pb.options.includes("kind")) && pb.candidates && (
            <>
              <select aria-label={`Choice for ${pb.key}`} className="h-7 rounded-md border bg-background px-1" value={pick} onChange={(e) => setPick(e.target.value)}>
                <option value="">(choose)</option>
                {pb.candidates.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !pick}
                onClick={() => decide(pb.key, pb.options.includes("kind") && !pick.includes("-") && !pick.startsWith("@") ? { action: "kind", kind: pick as never } : { action: "use", id: pick })}
              >
                {pb.options.includes("kind") ? "Use this" : "Same as this"}
              </Button>
            </>
          )}
          {pb.options.includes("exclude") && <Button size="sm" variant="outline" disabled={busy} onClick={() => decide(pb.key, { action: "exclude" })}>Leave out</Button>}
          {pb.options.includes("accept") && (
            <>
              <Input className="h-7 w-72" placeholder="Why the differences are expected" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason" />
              <Button size="sm" variant="outline" disabled={busy || reason.trim().length < 3} onClick={() => decide(pb.key, { action: "accept", reason })}>Accept</Button>
            </>
          )}
        </div>
      )}
    </li>
  );
}
