"use client";

import type { GrantType } from "@/lib/instruments";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, FileUp, Loader2, TriangleAlert } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  FIELD_LABELS,
  IMPORT_FIELDS,
  REQUIRED_FIELDS,
  createLabel,
  draftOutcome,
  type ColumnMapping,
  type ImportRow,
  type ImportTotals,
} from "@/lib/import/columns";
import { OcfStep, type OcfUpload } from "./ocf-step";
import { reportError } from "@/lib/report-error";

type EquityType = GrantType;
interface SheetPreview {
  name: string;
  headers: string[];
  sample: string[][];
  rowCount: number;
  guess: ColumnMapping;
}
// `staging` is a handle to the uploaded bytes (not a document yet); `fileName` is the name just uploaded.
type Upload =
  | { kind: "sheet"; staging: string; fileName: string; sheets: SheetPreview[] }
  | { kind: "pdf"; staging: string; fileName: string; rows: ImportRow[]; totals: ImportTotals; model: string; notes: string | null; pages: number; strikeNote: string | null }
  | OcfUpload;
interface DraftResult {
  batchId: string;
  drafted: { line: number; change_id: string; summary: string }[];
  skipped: { line: number; problems: string[] }[];
  totals: ImportTotals;
}

const num = (n: number) => new Intl.NumberFormat("en-US").format(n);

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.message ?? d.error ?? "Request failed");
  return d as T;
}

/**
 * `secondFactorPending`: the owner has not enrolled a second factor yet (company still empty). They
 * upload, preview and create drafts; applying waits until they add one on /mfa.
 */
export function ImportClient({ currency, secondFactorPending = false }: { currency: string; secondFactorPending?: boolean }) {
  const [upload, setUpload] = useState<Upload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setErrorState] = useState<string | null>(null);
  // Every error shown on this page also goes to monitoring (scrubbed server-side), with context,
  // once per message per page load (the live preview can repeat the same one).
  const [reported] = useState(() => new Set<string>());
  const setError = useCallback(
    (message: string | null) => {
      setErrorState(message);
      if (message && !reported.has(message)) {
        reported.add(message);
        reportError(new Error(message), "onboarding import");
      }
    },
    [reported]
  );
  const [drafts, setDrafts] = useState<DraftResult | null>(null);
  const [applied, setApplied] = useState<{ applied: number; total: number; failed: { id: string; note: string | null }[] } | null>(null);

  const onFile = async (file: File) => {
    setBusy(true);
    setError(null);
    setUpload(null);
    setDrafts(null);
    setApplied(null);
    const form = new FormData();
    form.append("file", file);
    try {
      const r = await fetch("/api/onboarding/upload", { method: "POST", body: form });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? "Upload failed");
      setUpload(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  };

  const applyAll = async () => {
    if (!drafts) return;
    setBusy(true);
    setError(null);
    try {
      setApplied(await post("/api/admin/changes", { action: "apply_batch", batchId: drafts.batchId }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Apply failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileUp className="h-5 w-5" /> 1. Upload
          </CardTitle>
          <CardDescription>
            A spreadsheet (.xlsx or .csv, one row per grant: name, email, shares, grant date...) is read here, no AI. A PDF grant letter is read by
            an AI model; you check every value before anything is drafted. An OCF package (.zip, Open Cap Format) from another cap-table tool is read
            here too. Max 4 MB.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <input
            type="file"
            accept=".xlsx,.csv,.pdf,.zip,.json"
            aria-label="Cap table file"
            disabled={busy}
            onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
            className="text-sm"
          />
          {busy && !upload && (
            <p className="mt-3 text-sm text-muted-foreground flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Reading the file...
            </p>
          )}
        </CardContent>
      </Card>

      {error && <p className="p-3 rounded-md bg-destructive/10 text-destructive text-sm">{error}</p>}

      {upload?.kind === "sheet" && !drafts && <SheetStep upload={upload} onDrafts={setDrafts} onError={setError} />}
      {upload?.kind === "pdf" && !drafts && <PdfStep upload={upload} onDrafts={setDrafts} onError={setError} />}
      {upload?.kind === "ocf" && !drafts && <OcfStep upload={upload} onDrafts={setDrafts} onError={setError} />}

      {drafts && secondFactorPending && (
        <Card>
          <CardHeader>
            <CardTitle>
              {drafts.drafted.length} draft{drafts.drafted.length === 1 ? "" : "s"} ready. Add a second factor to review and apply them.
            </CardTitle>
            <CardDescription>
              Nothing is applied yet and nothing is visible to employees. The second factor (Face ID, Touch ID or an authenticator app) protects your cap table.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <Totals totals={drafts.totals} />
            {drafts.skipped.length > 0 && (
              <p className="text-muted-foreground">
                {drafts.skipped.length} row(s) not drafted: you will see why in the admin.
              </p>
            )}
            <Link href="/mfa?next=%2Fadmin&from=onboarding" className="inline-flex">
              <Button type="button">Add a second factor</Button>
            </Link>
          </CardContent>
        </Card>
      )}

      {drafts && !secondFactorPending && (
        <Card>
          <CardHeader>
            <CardTitle>3. Review and apply</CardTitle>
            <CardDescription>{draftOutcome(drafts)}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <Totals totals={drafts.totals} />
            {drafts.skipped.length > 0 && (
              <div className="rounded-md border border-warning/40 p-3">
                <p className="font-medium flex items-center gap-2">
                  <TriangleAlert className="h-4 w-4 text-warning" /> {drafts.skipped.length} row(s) not drafted
                </p>
                <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                  {drafts.skipped.slice(0, 30).map((s) => (
                    <li key={s.line}>
                      Line {s.line}: {s.problems.join("; ")}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <ul className="max-h-64 overflow-auto rounded-md border divide-y">
              {drafts.drafted.map((d) => (
                <li key={d.change_id} className="px-3 py-1.5">
                  <span className="text-muted-foreground">Line {d.line}:</span> {d.summary}
                </li>
              ))}
            </ul>
            {applied ? (
              <div className="rounded-md bg-success/10 p-3">
                <p className="font-medium flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-success" /> Applied {applied.applied} of {applied.total}.
                </p>
                {applied.failed.length > 0 && (
                  <ul className="list-disc pl-5 mt-1">
                    {applied.failed.map((f) => (
                      <li key={f.id}>{f.note ?? "failed"}</li>
                    ))}
                  </ul>
                )}
                <p className="mt-2">
                  <Link href="/admin" className="text-primary underline">
                    Open the admin
                  </Link>{" "}
                  to invite your team: each holder sees only their own grants.
                </p>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={applyAll} disabled={busy || drafts.drafted.length === 0}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : `Apply all ${drafts.drafted.length} drafts`}
                </Button>
                <Link href="/admin" className="inline-flex items-center px-3 text-sm text-primary underline">
                  Review one by one in Drafted changes
                </Link>
              </div>
            )}
            <p className="text-xs text-muted-foreground">Amounts in {currency}. Strike prices missing from the file use the company&apos;s strike tier for the grant date.</p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Totals({ totals }: { totals: ImportTotals }) {
  return (
    <>
    <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
      <Stat label="Valid rows" value={`${totals.valid} / ${totals.rows}`} />
      <Stat label="Holders" value={num(totals.holders)} />
      <Stat label="Total shares" value={num(totals.shares)} />
      <Stat label="By type" value={(Object.entries(totals.byType) as [string, number][]).filter(([, v]) => v).map(([k, v]) => `${k} ${num(v)}`).join(" · ") || "-"} />
      <Stat
        label="Check"
        value={totals.matches === null ? "No total to compare" : totals.matches ? "Matches the total" : `Expected ${num(totals.target ?? 0)}`}
        tone={totals.matches === false ? "bad" : totals.matches ? "good" : undefined}
      />
      {(totals.alreadyDrafted ?? 0) > 0 && <Stat label="Already drafted" value={`${num(totals.alreadyDrafted)} left out`} tone="bad" />}
    </div>
    {(totals.review ?? []).length > 0 && (
      <div className="rounded-md border border-destructive/50 bg-destructive/5 p-3 text-sm" role="alert">
        <p className="font-medium">Instruments to review (not posted)</p>
        <ul className="mt-1 list-disc pl-5">
          {totals.review.map((r) => (
            <li key={r.label}>
              {r.reason}: {r.rows} row{r.rows === 1 ? "" : "s"} (line{r.lines.length === 1 ? "" : "s"} {r.lines.slice(0, 10).join(", ")}
              {r.lines.length > 10 ? ", ..." : ""})
            </li>
          ))}
        </ul>
      </div>
    )}
    </>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" }) {
  return (
    <div className={`rounded-md border p-2 ${tone === "bad" ? "border-destructive/50 bg-destructive/5" : tone === "good" ? "border-success/50 bg-success/5" : ""}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="font-medium">{value}</p>
    </div>
  );
}

function RowsTable({ rows }: { rows: ImportRow[] }) {
  return (
    <div className="max-h-80 overflow-auto rounded-md border">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-muted">
          <tr className="text-left">
            {["Line", "Name", "Email", "Shares", "Type", "Grant date", "Strike", "Problems"].map((h) => (
              <th key={h} className="px-2 py-1 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 200).map((r) => (
            <tr key={r.line} className={`border-t ${r.problems.length ? "bg-destructive/5" : ""}`}>
              <td className="px-2 py-1">{r.line}</td>
              <td className="px-2 py-1">{r.full_name}</td>
              <td className="px-2 py-1">{r.email}</td>
              <td className="px-2 py-1 text-right">{r.shares !== null ? num(r.shares) : ""}</td>
              <td className="px-2 py-1">{r.equity_type}</td>
              <td className="px-2 py-1">{r.grant_date}</td>
              <td className="px-2 py-1">{r.strike_price ?? "tier"}</td>
              <td className="px-2 py-1 text-destructive">{r.problems.join("; ")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SheetStep({ upload, onDrafts, onError }: { upload: Extract<Upload, { kind: "sheet" }>; onDrafts: (d: DraftResult) => void; onError: (e: string | null) => void }) {
  const [sheetName, setSheetName] = useState(upload.sheets[0].name);
  const sheet = upload.sheets.find((s) => s.name === sheetName) ?? upload.sheets[0];
  const [mapping, setMapping] = useState<ColumnMapping>(sheet.guess);
  const [defaultType, setDefaultType] = useState<EquityType | "">("BSPCE");
  const [vestingTemplate, setVestingTemplate] = useState("standard_4y_1y_cliff");
  const [vestingTouched, setVestingTouched] = useState(false);
  const [defaultVestingRecorded, setDefaultVestingRecorded] = useState(false);
  const [expected, setExpected] = useState("");
  const [preview, setPreview] = useState<{ rows: ImportRow[]; totals: ImportTotals; strikeNote: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmMismatch, setConfirmMismatch] = useState(false);

  const body = useCallback(
    () => ({
      staging: upload.staging,
      fileName: upload.fileName,
      sheet: sheetName,
      mapping,
      defaultType: defaultType || null,
      vestingTemplate,
      expectedTotal: expected.trim() ? Number(expected.replace(/\s/g, "")) : null,
    }),
    [upload.staging, upload.fileName, sheetName, mapping, defaultType, vestingTemplate, expected]
  );

  useEffect(() => {
    const t = setTimeout(() => {
      post<{ rows: ImportRow[]; totals: ImportTotals; strikeNote: string | null; defaultVestingRecorded?: boolean }>("/api/onboarding/import", { action: "preview", ...body() })
        .then((d) => {
          setPreview(d);
          setDefaultVestingRecorded(!!d.defaultVestingRecorded);
          // A recorded company default is the preselected choice, until the admin picks another one.
          if (d.defaultVestingRecorded && !vestingTouched && vestingTemplate !== "company_default") setVestingTemplate("company_default");
          setConfirmMismatch(false);
          onError(null);
        })
        .catch((e) => {
          setPreview(null);
          onError(e.message);
        });
    }, 250);
    return () => clearTimeout(t);
  }, [body, onError, vestingTouched, vestingTemplate]);

  const draft = async () => {
    setBusy(true);
    try {
      onDrafts(await post<DraftResult>("/api/onboarding/import", { action: "draft", ...body(), confirmMismatch }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  const missing = REQUIRED_FIELDS.filter((f) => mapping[f] < 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle>2. Match the columns</CardTitle>
        <CardDescription>
          {upload.fileName}: we guessed the columns. Fix any that is wrong. Rows with a problem are listed and not drafted.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {upload.sheets.length > 1 && (
          <label className="flex items-center gap-2">
            Sheet
            <select
              value={sheetName}
              onChange={(e) => {
                setSheetName(e.target.value);
                setMapping(upload.sheets.find((s) => s.name === e.target.value)!.guess);
              }}
              className="h-9 rounded-md border bg-background px-2"
            >
              {upload.sheets.map((s) => (
                <option key={s.name}>{s.name}</option>
              ))}
            </select>
          </label>
        )}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
          {IMPORT_FIELDS.map((f) => (
            <label key={f} className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                {FIELD_LABELS[f]}
                {REQUIRED_FIELDS.includes(f) ? " *" : ""}
              </span>
              <select
                value={mapping[f]}
                onChange={(e) => setMapping({ ...mapping, [f]: Number(e.target.value) })}
                className="h-9 rounded-md border bg-background px-2"
                aria-label={FIELD_LABELS[f]}
              >
                <option value={-1}>(none)</option>
                {sheet.headers.map((h, i) => (
                  <option key={i} value={i}>
                    {h || `Column ${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-4 items-end">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Type when the row has none</span>
            <select value={defaultType} onChange={(e) => setDefaultType(e.target.value as EquityType | "")} className="h-9 rounded-md border bg-background px-2">
              <option value="">(require a type)</option>
              <option value="BSPCE">BSPCE</option>
              <option value="BSA">BSA</option>
              <option value="SO">Stock options</option>
            </select>
          </label>
          <VestingChoiceSelect
            value={vestingTemplate}
            defaultRecorded={defaultVestingRecorded}
            onChange={(v) => {
              setVestingTouched(true);
              setVestingTemplate(v);
            }}
          />
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Expected total shares (optional)</span>
            <Input value={expected} onChange={(e) => setExpected(e.target.value)} inputMode="numeric" className="w-40" />
          </label>
        </div>
        {preview && (
          <>
            <Totals totals={preview.totals} />
            {preview.strikeNote && <p className="text-muted-foreground">{preview.strikeNote}</p>}
            <RowsTable rows={preview.rows} />
          </>
        )}
        {missing.length > 0 && <p className="text-destructive">Map these columns first: {missing.map((f) => FIELD_LABELS[f]).join(", ")}</p>}
        {preview && <DraftGate totals={preview.totals} confirm={confirmMismatch} onConfirm={setConfirmMismatch} />}
        <Button
          type="button"
          onClick={draft}
          disabled={busy || missing.length > 0 || !preview || preview.totals.valid === 0 || (preview.totals.matches === false && !confirmMismatch)}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : createLabel(preview?.totals)}
        </Button>
      </CardContent>
    </Card>
  );
}

/** A red totals check blocks drafting until the admin ticks "Create anyway". */
function DraftGate({ totals, confirm, onConfirm }: { totals: ImportTotals; confirm: boolean; onConfirm: (v: boolean) => void }) {
  const drafted = totals.alreadyDrafted ?? 0;
  const left = totals.rows - totals.valid - drafted;
  return (
    <div className="space-y-2">
      {drafted > 0 && (
        <p className="text-destructive">
          {drafted} row{drafted === 1 ? " is" : "s are"} already waiting in the approval inbox (same file or same grant) and will not be drafted again.
        </p>
      )}
      {left > 0 && (
        <p className="text-destructive">
          {left} row{left === 1 ? "" : "s"} with problems will not be drafted. Fix the file or the mapping to include {left === 1 ? "it" : "them"}.
        </p>
      )}
      {totals.matches === false && (
        <label className="flex items-center gap-2 rounded-md border border-destructive/50 bg-destructive/5 p-2">
          <input type="checkbox" checked={confirm} onChange={(e) => onConfirm(e.target.checked)} />
          The valid rows add up to {num(totals.shares)}, not {num(totals.target ?? 0)}. Create anyway.
        </label>
      )}
    </div>
  );
}

function PdfStep({ upload, onDrafts, onError }: { upload: Extract<Upload, { kind: "pdf" }>; onDrafts: (d: DraftResult) => void; onError: (e: string | null) => void }) {
  const [rows, setRows] = useState(upload.rows);
  const [busy, setBusy] = useState(false);
  const [vestingTemplate, setVestingTemplate] = useState("standard_4y_1y_cliff");
  const edit = (i: number, field: keyof ImportRow, value: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [field]: value, problems: [] } : r)));

  const draft = async () => {
    setBusy(true);
    try {
      onDrafts(await post<DraftResult>("/api/onboarding/import", { action: "draft", staging: upload.staging, fileName: upload.fileName, rows, vestingTemplate }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>2. Check what was read</CardTitle>
        <CardDescription>
          {upload.fileName} ({upload.pages} page{upload.pages === 1 ? "" : "s"}), read by {upload.model}. Check every value against the letter. A grant letter rarely
          states the email: add it, it is how the holder signs in.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {upload.notes && <p className="rounded-md bg-muted p-2">Model notes: {upload.notes}</p>}
        {upload.strikeNote && <p className="text-muted-foreground">{upload.strikeNote}</p>}
        <VestingChoiceSelect value={vestingTemplate} onChange={setVestingTemplate} defaultRecorded={false} />
        {rows.length === 0 && <p>No grant found in this document.</p>}
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-2 md:grid-cols-6 gap-2 rounded-md border p-2">
            {(["full_name", "email", "shares", "equity_type", "grant_date", "strike_price"] as const).map((f) => (
              <label key={f} className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">{FIELD_LABELS[f]}</span>
                <Input value={String(r[f] ?? "")} onChange={(e) => edit(i, f, e.target.value)} aria-label={`${FIELD_LABELS[f]} ${i + 1}`} />
              </label>
            ))}
            {r.problems.length > 0 && <p className="col-span-full text-xs text-destructive">{r.problems.join("; ")}</p>}
          </div>
        ))}
        <Button type="button" onClick={draft} disabled={busy || rows.length === 0}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : `Create ${rows.length} draft${rows.length === 1 ? "" : "s"}`}
        </Button>
      </CardContent>
    </Card>
  );
}

/** Vesting for rows that have no vesting columns. Jeremy's rule: people choose, a template is preselected. */
const VESTING_CHOICES: { id: string; label: string }[] = [
  { id: "company_default", label: "Company default vesting" },
  { id: "standard_4y_1y_cliff", label: "Standard: 4 years, 1-year cliff, linear" },
  { id: "backloaded_4y_10_20_30_40", label: "Back-loaded 10/20/30/40 (4 years, 1-year cliff)" },
  { id: "3y_1y_cliff", label: "3 years, 1-year cliff, linear" },
  { id: "no_vesting", label: "No vesting (fully vested at grant)" },
];

function VestingChoiceSelect({ value, onChange, defaultRecorded }: { value: string; onChange: (v: string) => void; defaultRecorded: boolean }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">Vesting for rows without vesting columns</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-9 rounded-md border bg-background px-2">
        {VESTING_CHOICES.filter((c) => c.id !== "company_default" || defaultRecorded).map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </select>
    </label>
  );
}
