"use client";

// OCF package preview (step 2 of the import). Rows come from the package as read on the server; the
// admin cannot edit them here (fix the package instead), only choose what plain OCF options are and
// the expected total. Every object that is not imported is listed in the warnings.
import { useState } from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createLabel, type ImportRow, type ImportTotals } from "@/lib/import/columns";

export interface OcfUpload {
  kind: "ocf";
  staging: string;
  fileName: string;
  issuer: { name: string; asOf: string };
  rows: ImportRow[];
  totals: ImportTotals;
  warnings: string[];
  strikeNote: string | null;
}
interface DraftResult {
  batchId: string;
  drafted: { line: number; change_id: string; summary: string }[];
  skipped: { line: number; problems: string[] }[];
  totals: ImportTotals;
}

const num = (n: number) => new Intl.NumberFormat("en-US").format(n);

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch("/api/onboarding/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.message ?? d.error ?? "Request failed");
  return d as T;
}

export function OcfStep({ upload, onDrafts, onError }: { upload: OcfUpload; onDrafts: (d: DraftResult) => void; onError: (e: string | null) => void }) {
  const [preview, setPreview] = useState({ rows: upload.rows, totals: upload.totals, warnings: upload.warnings, strikeNote: upload.strikeNote });
  const [optionType, setOptionType] = useState<"SO" | "BSPCE">("SO");
  const [expected, setExpected] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const body = (o: "SO" | "BSPCE", exp: string) => ({
    staging: upload.staging,
    fileName: upload.fileName,
    optionType: o,
    expectedTotal: /^\d+$/.test(exp.trim()) ? Number(exp.trim()) : undefined,
  });
  const refresh = async (o: "SO" | "BSPCE", exp: string) => {
    setBusy(true);
    onError(null);
    try {
      setPreview(await post<typeof preview>({ action: "preview", ...body(o, exp) }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };
  const draft = async () => {
    setBusy(true);
    onError(null);
    try {
      onDrafts(await post<DraftResult>({ action: "draft", ...body(optionType, expected), confirmMismatch: confirm }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  const { rows, totals, warnings } = preview;
  const left = totals.rows - totals.valid;
  return (
    <Card>
      <CardHeader>
        <CardTitle>2. Check the OCF package</CardTitle>
        <CardDescription>
          {upload.fileName}: {upload.issuer.name || "unnamed issuer"}, as of {upload.issuer.asOf || "an unknown date"}. Each grant becomes a draft in the approval inbox;
          nothing changes until you apply them.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          <Stat label="Valid grants" value={`${totals.valid} / ${totals.rows}`} />
          <Stat label="Holders" value={num(totals.holders)} />
          <Stat label="Total shares" value={num(totals.shares)} />
          <Stat label="Check" value={totals.matches === null ? "No total to compare" : totals.matches ? "Matches the total" : `Expected ${num(totals.target ?? 0)}`} />
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">OCF options without a type are</span>
            <select
              className="h-9 rounded-md border bg-background px-2"
              value={optionType}
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value === "BSPCE" ? "BSPCE" : "SO";
                setOptionType(v);
                refresh(v, expected);
              }}
            >
              <option value="SO">Stock options (SO)</option>
              <option value="BSPCE">BSPCE</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Expected total shares (optional)</span>
            <Input value={expected} inputMode="numeric" onChange={(e) => setExpected(e.target.value)} onBlur={() => refresh(optionType, expected)} className="w-40" />
          </label>
        </div>
        {preview.strikeNote && <p className="text-muted-foreground">{preview.strikeNote}</p>}
        {warnings.length > 0 && (
          <div className="rounded-md border border-warning/40 p-3">
            <p className="font-medium flex items-center gap-2">
              <TriangleAlert className="h-4 w-4 text-warning" /> Not imported or to do after applying ({warnings.length})
            </p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="max-h-80 overflow-auto rounded-md border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-muted">
              <tr className="text-left">
                {["#", "Name", "Email", "Shares", "Type", "Grant date", "Strike", "Vesting", "Problems"].map((h) => (
                  <th key={h} className="px-2 py-1 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.line} className={`border-t ${r.problems.length ? "bg-destructive/5" : ""}`}>
                  <td className="px-2 py-1">{r.line}</td>
                  <td className="px-2 py-1">{r.full_name}</td>
                  <td className="px-2 py-1">{r.email}</td>
                  <td className="px-2 py-1 text-right">{r.shares !== null ? num(r.shares) : ""}</td>
                  <td className="px-2 py-1">{r.equity_type}</td>
                  <td className="px-2 py-1">{r.grant_date}</td>
                  <td className="px-2 py-1">{r.strike_price ?? "tier"}</td>
                  <td className="px-2 py-1">
                    {r.vesting_months !== null
                      ? `${r.vesting_months} mo, cliff ${r.cliff_months ?? 0}${r.yearly_percentages?.length ? `, ${r.yearly_percentages.join("/")}` : ""}`
                      : "not recorded"}
                  </td>
                  <td className="px-2 py-1 text-destructive">{r.problems.join("; ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {left > 0 && <p className="text-destructive">{left} grant{left === 1 ? "" : "s"} with problems will not be drafted.</p>}
        {totals.matches === false && (
          <label className="flex items-center gap-2 rounded-md border border-destructive/50 bg-destructive/5 p-2">
            <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
            The valid grants add up to {num(totals.shares)}, not {num(totals.target ?? 0)}. Create anyway.
          </label>
        )}
        <Button type="button" onClick={draft} disabled={busy || totals.valid === 0 || (totals.matches === false && !confirm)}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : createLabel(totals)}
        </Button>
      </CardContent>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border p-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="font-medium">{value}</p>
    </div>
  );
}
