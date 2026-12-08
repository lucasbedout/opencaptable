"use client";

// Admin: the shareholder register. Cap table on any date (or just before / after an operation),
// the numbered journal of operations, a form for each kind of operation, and the set-up
// (accounts, classes, pools). Figures are fetched at run time for the signed-in admin; none live in
// this bundle. Every posting goes through /api/admin/register/operations (one DB transaction).
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { INSTRUMENT_KINDS, INSTRUMENT_LABELS, type InstrumentKind } from "@/lib/instruments";
import type { CapTable } from "@/lib/register/ledger";
import { RegisterReports } from "./register-reports";

type Account = { id: string; account_number: number; display_name: string; kind: "individual" | "legal_entity"; email: string | null; user_id: string | null; archived_at: string | null };
type SecClass = { id: string; code: string; name: string; kind: InstrumentKind; category: "share" | "right"; underlying_class_id: string | null; exercise_ratio_numerator: number | null; exercise_ratio_denominator: number | null; created_on: string; retired_on: string | null };
type Pool = { id: string; name: string; security_class_id: string };
type Line = { id: string; line_no: number; account_id: string; security_class_id: string; quantity: number; pool_id: string | null; pool_effect: string | null };
type Operation = {
  id: string; operation_number: number | null; kind: string; status: "pending" | "posted" | "withdrawn"; effective_date: string; inscription_date: string | null; adjustment: boolean; posted_at: string | null;
  description: string | null; ratio_numerator: number | null; ratio_denominator: number | null; rounding: string | null; unit_price: number | null;
  approved_by: string; corrects_operation_id: string | null; source_id: string | null; evidence_document_id: string | null; lines: Line[];
};

const num = (n: number) => n.toLocaleString("fr-FR");
const today = () => new Date().toISOString().slice(0, 10);

async function api<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
  return d as T;
}

export function RegisterPanel() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [classes, setClasses] = useState<SecClass[]>([]);
  const [pools, setPools] = useState<Pool[]>([]);
  const [ops, setOps] = useState<Operation[]>([]);
  const [table, setTable] = useState<CapTable | null>(null);
  const [cut, setCut] = useState<string>(`date=${today()}`);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [setup, o, t] = await Promise.all([
        api<{ accounts: Account[]; classes: SecClass[]; pools: Pool[] }>("/api/admin/register/setup"),
        api<{ operations: Operation[] }>("/api/admin/register/operations"),
        api<{ capTable: CapTable }>(`/api/admin/register/cap-table?${cut}`),
      ]);
      setAccounts(setup.accounts);
      setClasses(setup.classes);
      setPools(setup.pools);
      setOps(o.operations);
      setTable(t.capTable);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [cut]);

  useEffect(() => {
    reload();
  }, [reload]);

  const accountName = useMemo(() => Object.fromEntries(accounts.map((a) => [a.id, `${a.account_number}. ${a.display_name}`])), [accounts]);
  const classCode = useMemo(() => Object.fromEntries(classes.map((c) => [c.id, c.code])), [classes]);

  const act = async (body: unknown, url = "/api/admin/register/operations", done = "Recorded.") => {
    setNotice(null);
    try {
      await api(url, body);
      setNotice(done);
      setError(null);
      await reload();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
      return false;
    }
  };

  return (
    <div className="space-y-6">
      {error && <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="rounded-md border border-success/50 bg-success/5 p-3 text-sm">{notice}</p>}

      <Card>
        <CardHeader>
          <CardTitle>Cap table from the register</CardTitle>
          <CardDescription>
            Holdings derived from posted operations. Pick a date, or the moment just before or after an operation.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">On date</span>
              <Input type="date" aria-label="Cap table date" defaultValue={today()} onChange={(e) => e.target.value && setCut(`date=${e.target.value}`)} className="w-44" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Or around operation</span>
              <select className="h-9 rounded-md border bg-background px-2" aria-label="Around operation" onChange={(e) => e.target.value && setCut(e.target.value)} defaultValue="">
                <option value="">(choose)</option>
                {ops.filter((o) => o.status === "posted").map((o) => (
                  <optgroup key={o.id} label={`No. ${o.operation_number} ${o.kind} ${o.effective_date}`}>
                    <option value={`before=${o.id}`}>Just before no. {o.operation_number}</option>
                    <option value={`after=${o.id}`}>Just after no. {o.operation_number}</option>
                  </optgroup>
                ))}
              </select>
            </label>
            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
          </div>
          {table && <CapTableView table={table} accountName={accountName} />}
        </CardContent>
      </Card>

      <OperationForm accounts={accounts.filter((a) => !a.archived_at)} classes={classes} pools={pools} ops={ops} onSubmit={(operation, reason) => act({ action: "post", operation, reason })} />

      <Card>
        <CardHeader>
          <CardTitle>Registre des mouvements</CardTitle>
          <CardDescription>Every operation in legal order. Nothing is edited or deleted: a mistake is fixed with a correction linked to the original.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto text-sm">
          <table className="w-full">
            <thead className="text-left text-xs text-muted-foreground">
              <tr><th className="p-1">No.</th><th className="p-1">Effective</th><th className="p-1">Inscribed</th><th className="p-1">Kind</th><th className="p-1">Lines</th><th className="p-1">Terms</th><th className="p-1">Approver</th><th className="p-1" /></tr>
            </thead>
            <tbody>
              {ops.map((o) => (
                <tr key={o.id} className={`border-t align-top ${o.status !== "posted" ? "bg-muted/40" : ""}`}>
                  <td className="p-1 font-mono">{o.operation_number ?? (o.status === "pending" ? "pending" : "withdrawn")}</td>
                  <td className="p-1 whitespace-nowrap">{o.effective_date}</td>
                  <td className="p-1 whitespace-nowrap">{o.inscription_date ?? ""}</td>
                  <td className="p-1">
                    {o.kind}
                    {o.adjustment && <div className="text-xs text-muted-foreground">adjusted ratio</div>}
                    {o.corrects_operation_id && <div className="text-xs text-muted-foreground">corrects no. {ops.find((x) => x.id === o.corrects_operation_id)?.operation_number}</div>}
                    {o.description && <div className="text-xs text-muted-foreground">{o.description}</div>}
                  </td>
                  <td className="p-1">
                    {o.lines.map((l) => (
                      <div key={l.id} className="whitespace-nowrap">
                        {accountName[l.account_id] ?? l.account_id.slice(0, 8)}: {l.quantity > 0 ? "+" : ""}{num(l.quantity)} {classCode[l.security_class_id]}
                        {l.pool_effect ? ` (pool ${l.pool_effect})` : ""}
                      </div>
                    ))}
                  </td>
                  <td className="p-1 text-xs">
                    {o.ratio_numerator ? `ratio ${o.ratio_numerator}/${o.ratio_denominator}, ${o.rounding ?? "down"}` : ""}
                    {o.unit_price !== null ? ` · ${o.unit_price}/unit` : ""}
                    {o.source_id ? <div className="text-muted-foreground">source {o.source_id}</div> : null}
                  </td>
                  <td className="p-1 text-xs">{o.approved_by}</td>
                  <td className="p-1 whitespace-nowrap">
                    {o.status === "pending" && (
                      <>
                        <Button size="sm" onClick={() => act({ action: "complete_exercise", id: o.id }, undefined, "Exercise completed: shares issued.")}>Complete</Button>{" "}
                        <Button size="sm" variant="outline" onClick={() => act({ action: "withdraw_exercise", id: o.id }, undefined, "Exercise withdrawn.")}>Withdraw</Button>
                      </>
                    )}
                    {o.status === "posted" && !ops.some((x) => x.corrects_operation_id === o.id) && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const why = window.prompt(`Reverse operation no. ${o.operation_number}. Why? (Record the right movement afterwards, or use the form's correction lines.)`);
                          if (why) act({ action: "post", operation: { kind: "correction", corrects_operation_id: o.id, description: why } }, undefined, "Correction recorded.");
                        }}
                      >
                        Reverse
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {ops.length === 0 && (
                <tr><td colSpan={7} className="p-2 text-muted-foreground">No operation yet.</td></tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <RegisterReports accounts={accounts} classes={classes} ops={ops} />

      <SetupCards accounts={accounts} classes={classes} pools={pools} act={act} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Import a register</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-sm text-muted-foreground">
          <p>
            Imports come from an agent connected to <span className="font-mono">/api/mcp</span>, whatever the source (another cap table
            product&apos;s export, a spreadsheet, signed minutes). The agent sends holders, classes, pools and movements with{" "}
            <span className="font-mono">check_register_import</span>, fixes or decides each problem, then publishes everything at once
            with <span className="font-mono">import_register</span>.
          </p>
          <p>With an approval-mode token, the import waits in Drafted changes until an admin applies it.</p>
        </CardContent>
      </Card>
    </div>
  );
}

function CapTableView({ table, accountName }: { table: CapTable; accountName: Record<string, string> }) {
  // Only classes held on this date get a column (retired ones included while still held).
  const shown = table.classes.filter((c) => c.quantity !== 0);
  const byAccount = new Map<string, Record<string, number>>();
  for (const h of table.holdings) byAccount.set(h.account_id, { ...(byAccount.get(h.account_id) ?? {}), [h.security_class_id]: h.quantity });
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <Stat label="Date" value={table.date} />
        <Stat label="Through operation" value={table.through_operation ? `no. ${table.through_operation}` : "-"} />
        <Stat label="Issued shares" value={num(table.issued_shares)} />
        <Stat label="Fully diluted" value={num(table.fully_diluted)} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="text-left text-xs text-muted-foreground">
            <tr>
              <th className="p-1">Account</th>
              {shown.map((c) => (
                <th key={c.security_class_id} className="p-1 text-right" title={c.name}>
                  {c.code}{c.retired ? " (retired)" : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...byAccount.entries()].map(([acct, q]) => (
              <tr key={acct} className="border-t">
                <td className="p-1">{accountName[acct] ?? acct.slice(0, 8)}</td>
                {shown.map((c) => (
                  <td key={c.security_class_id} className="p-1 text-right font-mono">{q[c.security_class_id] ? num(q[c.security_class_id]) : ""}</td>
                ))}
              </tr>
            ))}
            <tr className="border-t font-medium">
              <td className="p-1">Total</td>
              {shown.map((c) => (
                <td key={c.security_class_id} className="p-1 text-right font-mono">{num(c.quantity)}</td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      {table.pools.length > 0 && (
        <table className="w-full">
          <thead className="text-left text-xs text-muted-foreground">
            <tr><th className="p-1">Pool</th><th className="p-1 text-right">Authorized</th><th className="p-1 text-right">Granted</th><th className="p-1 text-right">Exercised</th><th className="p-1 text-right">Returned</th><th className="p-1 text-right">Outstanding</th><th className="p-1 text-right" title="Never granted before the authorization expired">Lapsed</th><th className="p-1 text-right">Available</th></tr>
          </thead>
          <tbody>
            {table.pools.map((p) => (
              <tr key={p.pool_id} className="border-t">
                <td className="p-1">{p.name}</td>
                {[p.authorized, p.granted, p.exercised, p.returned, p.outstanding, p.lapsed, p.available].map((v, i) => (
                  <td key={i} className="p-1 text-right font-mono">{num(v)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {table.undetermined.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Not in fully diluted (share count set at conversion): {table.undetermined.map((u) => `${num(u.quantity)} ${u.code}`).join(", ")}.
        </p>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border p-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value}</div>
    </div>
  );
}

const KINDS = ["issuance", "transfer", "conversion", "exercise", "split", "cancellation"] as const;

function OperationForm({ accounts, classes, pools, ops, onSubmit }: { accounts: Account[]; classes: SecClass[]; pools: Pool[]; ops: Operation[]; onSubmit: (op: Record<string, unknown>, reason?: string) => Promise<boolean> }) {
  const [kind, setKind] = useState<(typeof KINDS)[number]>("issuance");
  const [f, setF] = useState<Record<string, string>>({ effective_date: today(), rounding: "down" });
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  const n = (k: string) => (f[k] ? Number(f[k]) : undefined);
  const pick = (k: string, label: string, list: { id: string; label: string }[]) => (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <select aria-label={label} value={f[k] ?? ""} onChange={set(k)} className="h-9 rounded-md border bg-background px-2">
        <option value="">(choose)</option>
        {list.map((x) => (
          <option key={x.id} value={x.id}>{x.label}</option>
        ))}
      </select>
    </label>
  );
  const field = (k: string, label: string, type = "text") => (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <Input aria-label={label} type={type} value={f[k] ?? ""} onChange={set(k)} className="w-44" />
    </label>
  );
  const acc = accounts.map((a) => ({ id: a.id, label: `${a.account_number}. ${a.display_name}` }));
  const cls = (filter?: (c: SecClass) => boolean) => classes.filter(filter ?? (() => true)).map((c) => ({ id: c.id, label: `${c.code} (${INSTRUMENT_LABELS[c.kind]})` }));
  const poolList = pools.map((p) => ({ id: p.id, label: p.name }));

  const build = (): Record<string, unknown> => {
    const common = { kind, effective_date: f.effective_date, description: f.description || undefined, unit_price: n("unit_price"), source_document: f.source_document || undefined };
    switch (kind) {
      case "issuance":
      case "cancellation":
        return { ...common, lines: [{ account_id: f.account_id, security_class_id: f.class_id, quantity: n("quantity"), ...(f.pool_id ? { pool_id: f.pool_id } : {}) }] };
      case "transfer":
        return { ...common, from_account_id: f.account_id, to_account_id: f.to_account_id, security_class_id: f.class_id, quantity: n("quantity") };
      case "conversion":
      case "exercise":
        return {
          ...common,
          from_class_id: f.class_id,
          to_class_id: f.to_class_id,
          ratio_numerator: n("ratio_numerator"),
          ratio_denominator: n("ratio_denominator"),
          rounding: f.rounding,
          holders: [{ account_id: f.account_id, quantity: n("quantity"), ...(f.pool_id ? { pool_id: f.pool_id } : {}) }],
          ...(kind === "exercise" ? { pending: f.pending === "yes", adjustment: f.adjustment === "yes" } : {}),
        };
      case "split":
        return { ...common, security_class_id: f.class_id, ratio_numerator: n("ratio_numerator"), ratio_denominator: n("ratio_denominator"), rounding: f.rounding, nominal_value_after: n("nominal_value_after") };
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Record an operation</CardTitle>
        <CardDescription>
          You are the approver. All sides post together; the register refuses anything that would leave a holder negative on any date. It is inscribed in the accounts today; an earlier effective date needs a reason. {ops.length} operation{ops.length === 1 ? "" : "s"} shown.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap gap-3 items-end">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Kind</span>
            <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as (typeof KINDS)[number])} className="h-9 rounded-md border bg-background px-2">
              {KINDS.map((k) => (
                <option key={k} value={k}>{k}</option>
              ))}
            </select>
          </label>
          {field("effective_date", "Effective date", "date")}
          {kind !== "split" && pick("account_id", kind === "transfer" ? "From account" : "Account", acc)}
          {kind === "transfer" && pick("to_account_id", "To account", acc)}
          {pick("class_id", kind === "conversion" || kind === "exercise" ? "From class" : "Class", cls(kind === "split" ? (c) => c.category === "share" : kind === "exercise" ? (c) => c.category === "right" : undefined))}
          {(kind === "conversion" || kind === "exercise") && pick("to_class_id", "To class", cls((c) => c.category === "share"))}
          {kind !== "split" && field("quantity", "Quantity", "number")}
          {(kind === "conversion" || kind === "exercise" || kind === "split") && (
            <>
              {field("ratio_numerator", kind === "split" ? "New per" : "New shares", "number")}
              {field("ratio_denominator", kind === "split" ? "old (ratio)" : "per unit(s)", "number")}
              <label className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">Rounding</span>
                <select aria-label="Rounding" value={f.rounding} onChange={set("rounding")} className="h-9 rounded-md border bg-background px-2">
                  <option value="down">down</option>
                  <option value="nearest">nearest</option>
                  <option value="up">up</option>
                </select>
              </label>
            </>
          )}
          {kind === "split" && field("nominal_value_after", "New nominal value", "number")}
          {(kind === "issuance" || kind === "exercise" || kind === "cancellation") && poolList.length > 0 && pick("pool_id", "Pool (optional)", poolList)}
          {kind === "exercise" && (
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Status</span>
              <select aria-label="Exercise status" value={f.pending ?? "no"} onChange={set("pending")} className="h-9 rounded-md border bg-background px-2">
                <option value="no">Completed (issue shares now)</option>
                <option value="yes">Pending (proof not on file)</option>
              </select>
            </label>
          )}
          {kind === "exercise" && (
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Ratio</span>
              <select aria-label="Exercise ratio" value={f.adjustment ?? "no"} onChange={set("adjustment")} className="h-9 rounded-md border bg-background px-2">
                <option value="no">The right&apos;s terms on that date</option>
                <option value="yes">An adjustment (give the reason)</option>
              </select>
            </label>
          )}
          {kind !== "split" && field("unit_price", "Price per unit (optional)", "number")}
          {field("description", "Description")}
          {field("source_document", "Source document")}
          {field("reason", "Reason (backdated entry, adjustment)")}
        </div>
        <Button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            if (await onSubmit(build(), f.reason || undefined)) setF({ effective_date: f.effective_date, rounding: "down" });
            setBusy(false);
          }}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Post operation"}
        </Button>
      </CardContent>
    </Card>
  );
}

function SetupCards({ accounts, classes, pools, act }: { accounts: Account[]; classes: SecClass[]; pools: Pool[]; act: (body: unknown, url?: string, done?: string) => Promise<boolean> }) {
  const [acc, setAcc] = useState<Record<string, string>>({ kind: "individual" });
  const [cls, setCls] = useState<Record<string, string>>({ kind: "ordinary_share", created_on: today() });
  const [pool, setPool] = useState<Record<string, string>>({ authorized_on: today() });
  const url = "/api/admin/register/setup";
  const input = (state: Record<string, string>, setState: (f: (p: Record<string, string>) => Record<string, string>) => void, k: string, label: string, type = "text") => (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <Input aria-label={label} type={type} value={state[k] ?? ""} onChange={(e) => setState((p) => ({ ...p, [k]: e.target.value }))} className="w-44" />
    </label>
  );
  const opt = (v: string | undefined) => (v ? v : undefined);
  const isShare = ["ordinary_share", "preference_share", "absa_share"].includes(cls.kind);
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card>
        <CardHeader>
          <CardTitle>Accounts ({accounts.length})</CardTitle>
          <CardDescription>Individuals or legal entities. No email or login needed; adding one never invites anyone.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <select aria-label="Account kind" value={acc.kind} onChange={(e) => setAcc({ kind: e.target.value })} className="h-9 rounded-md border bg-background px-2">
            <option value="individual">Individual</option>
            <option value="legal_entity">Legal entity</option>
          </select>
          <div className="flex flex-wrap gap-2">
            {acc.kind === "individual" ? (
              <>{input(acc, setAcc, "first_name", "First name")}{input(acc, setAcc, "last_name", "Last name")}{input(acc, setAcc, "birth_date", "Birth date", "date")}</>
            ) : (
              <>{input(acc, setAcc, "legal_name", "Legal name")}{input(acc, setAcc, "legal_form", "Legal form")}{input(acc, setAcc, "registration_number", "Registration no.")}</>
            )}
            {input(acc, setAcc, "address", acc.kind === "individual" ? "Address" : "Registered office")}
            {input(acc, setAcc, "email", "Email (optional)", "email")}
          </div>
          <Button
            size="sm"
            onClick={async () => {
              const account = Object.fromEntries(Object.entries(acc).filter(([, v]) => v));
              if (await act({ action: "create_account", account }, url, "Account added. Nobody was invited.")) setAcc({ kind: acc.kind });
            }}
          >
            Add account
          </Button>
          <ul className="max-h-64 overflow-y-auto text-xs">
            {accounts.map((a) => (
              <li key={a.id} className={a.archived_at ? "text-muted-foreground line-through" : ""}>
                {a.account_number}. {a.display_name} {a.kind === "legal_entity" ? "(entity)" : ""} {a.user_id ? "· portal" : ""}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Security classes ({classes.length})</CardTitle>
          <CardDescription>Dated share classes and rights. A retired class stays in historical reports.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <div className="flex flex-wrap gap-2">
            {input(cls, setCls, "code", "Code")}
            {input(cls, setCls, "name", "Name")}
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Kind</span>
              <select aria-label="Class kind" value={cls.kind} onChange={(e) => setCls((p) => ({ ...p, kind: e.target.value }))} className="h-9 rounded-md border bg-background px-2">
                {INSTRUMENT_KINDS.map((k) => (
                  <option key={k} value={k}>{INSTRUMENT_LABELS[k]}</option>
                ))}
              </select>
            </label>
            {input(cls, setCls, "created_on", "Created on", "date")}
            {isShare ? (
              input(cls, setCls, "nominal_value", "Nominal value", "number")
            ) : (
              <>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">Converts into</span>
                  <select aria-label="Underlying class" value={cls.underlying_class_id ?? ""} onChange={(e) => setCls((p) => ({ ...p, underlying_class_id: e.target.value }))} className="h-9 rounded-md border bg-background px-2">
                    <option value="">(none)</option>
                    {classes.filter((c) => c.category === "share").map((c) => (
                      <option key={c.id} value={c.id}>{c.code}</option>
                    ))}
                  </select>
                </label>
                {input(cls, setCls, "exercise_ratio_numerator", "Shares", "number")}
                {input(cls, setCls, "exercise_ratio_denominator", "per right(s)", "number")}
                {input(cls, setCls, "exercise_price", "Exercise price", "number")}
                {cls.kind === "bsa" && (
                  <label className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground">Attached to ABSA class</span>
                    <select aria-label="Attached to" value={cls.attached_to_class_id ?? ""} onChange={(e) => setCls((p) => ({ ...p, attached_to_class_id: e.target.value }))} className="h-9 rounded-md border bg-background px-2">
                      <option value="">(not attached)</option>
                      {classes.filter((c) => c.kind === "absa_share").map((c) => (
                        <option key={c.id} value={c.id}>{c.code}</option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}
            {input(cls, setCls, "characteristics", "Characteristics")}
          </div>
          <Button
            size="sm"
            onClick={async () => {
              const numeric = ["nominal_value", "exercise_ratio_numerator", "exercise_ratio_denominator", "exercise_price"];
              const securityClass = Object.fromEntries(
                Object.entries(cls)
                  .filter(([, v]) => v)
                  .map(([k, v]) => [k, numeric.includes(k) ? Number(v) : v])
              );
              if (await act({ action: "create_class", securityClass }, url, "Class added.")) setCls({ kind: cls.kind, created_on: cls.created_on });
            }}
          >
            Add class
          </Button>
          <ul className="max-h-64 overflow-y-auto text-xs">
            {classes.map((c) => (
              <li key={c.id}>
                {c.code}: {c.name} · {INSTRUMENT_LABELS[c.kind]} · from {c.created_on}
                {c.retired_on ? ` · retired ${c.retired_on}` : ""}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Pools ({pools.length})</CardTitle>
          <CardDescription>Rights a general meeting authorized, with dated authorizations.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <div className="flex flex-wrap gap-2">
            {input(pool, setPool, "name", "New pool name")}
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Right class</span>
              <select aria-label="Pool class" value={pool.security_class_id ?? ""} onChange={(e) => setPool((p) => ({ ...p, security_class_id: e.target.value }))} className="h-9 rounded-md border bg-background px-2">
                <option value="">(choose)</option>
                {classes.filter((c) => c.category === "right").map((c) => (
                  <option key={c.id} value={c.id}>{c.code}</option>
                ))}
              </select>
            </label>
          </div>
          <Button size="sm" onClick={() => act({ action: "create_pool", pool: { name: pool.name, security_class_id: pool.security_class_id } }, url, "Pool added.")}>Add pool</Button>
          <div className="flex flex-wrap gap-2 pt-2">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Pool</span>
              <select aria-label="Pool to authorize" value={pool.pool_id ?? ""} onChange={(e) => setPool((p) => ({ ...p, pool_id: e.target.value }))} className="h-9 rounded-md border bg-background px-2">
                <option value="">(choose)</option>
                {pools.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </label>
            {input(pool, setPool, "quantity", "Quantity (+/-)", "number")}
            {input(pool, setPool, "authorized_on", "Authorized on", "date")}
            {input(pool, setPool, "resolution", "Resolution")}
          </div>
          <Button
            size="sm"
            onClick={() =>
              act(
                { action: "authorize_pool", authorization: { pool_id: pool.pool_id, quantity: Number(pool.quantity), authorized_on: pool.authorized_on, resolution: opt(pool.resolution) } },
                url,
                "Authorization recorded."
              )
            }
          >
            Record authorization
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
