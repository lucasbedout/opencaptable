"use client";

// Admin: register reports (Excel / PDF downloads), evidence linked to register records, dated
// valuations, and a check that every stored document still matches its recorded SHA-256.
// Files are generated on the server for the signed-in admin; no figure lives in this bundle.
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Account = { id: string; account_number: number; display_name: string };
type SecClass = { id: string; code: string; name: string };
type Op = { id: string; operation_number: number | null; kind: string; effective_date: string; status: string };
type Doc = { id: string; title: string; sha256: string };
type Evidence = { id: string; entity: string; entity_id: string; document_id: string; role: string; signed_on: string | null; signers: string | null; signature_method: string | null; signature_reference: string | null; sha256_at_link: string; title: string };
type Valuation = { id: string; security_class_id: string; valued_on: string; price_per_unit: number; currency: string; method: string; basis: string | null; replaces_id: string | null; replaced: boolean };
type Verify = { checked: number; ok: number; mismatched: { document_id: string; title: string; recorded: string; actual: string | null }[] };

const today = () => new Date().toISOString().slice(0, 10);
const select = "h-9 rounded-md border bg-background px-2";

async function api<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
  return d as T;
}

function Downloads({ query, label }: { query: string; label: string }) {
  return (
    <span className="inline-flex gap-2">
      {(["xlsx", "pdf"] as const).map((f) => (
        <a key={f} className="text-primary underline" href={`/api/admin/register/reports?${query}&format=${f}`} aria-label={`${label} (${f === "xlsx" ? "Excel" : "PDF"})`}>
          {f === "xlsx" ? "Excel" : "PDF"}
        </a>
      ))}
    </span>
  );
}

export function RegisterReports({ accounts, classes, ops }: { accounts: Account[]; classes: SecClass[]; ops: Op[] }) {
  const [date, setDate] = useState(today());
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [account, setAccount] = useState("");
  const [docs, setDocs] = useState<Doc[]>([]);
  const [evidence, setEvidence] = useState<Evidence[]>([]);
  const [valuations, setValuations] = useState<Valuation[]>([]);
  const [verify, setVerify] = useState<Verify | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ev, setEv] = useState({ entity_id: "", document_id: "", role: "signed_original", signed_on: "", signers: "", signature_method: "", signature_reference: "" });
  const [val, setVal] = useState({ security_class_id: "", valued_on: today(), price_per_unit: "", method: "board_decision", basis: "", replaces_id: "" });

  const load = useCallback(
    () =>
      Promise.all([api<{ evidence: Evidence[]; valuations: Valuation[] }>("/api/admin/register/evidence"), api<{ documents: Doc[] }>("/api/admin/documents")]).then(
        ([e, d]) => {
          setEvidence(e.evidence);
          setValuations(e.valuations);
          setDocs(d.documents);
        },
        (x) => setError(x instanceof Error ? x.message : "Failed to load")
      ),
    []
  );
  useEffect(() => {
    load();
  }, [load]);

  const run = async (body: unknown, done: string) => {
    setNotice(null);
    setError(null);
    try {
      const r = await api<unknown>("/api/admin/register/evidence", body);
      setNotice(done);
      await load();
      return r;
    } catch (x) {
      setError(x instanceof Error ? x.message : "Failed");
      return null;
    }
  };

  const opLabel = (id: string) => {
    const o = ops.find((x) => x.id === id);
    return o ? `operation no. ${o.operation_number ?? "pending"} (${o.kind}, ${o.effective_date})` : id.slice(0, 8);
  };
  const classCode = (id: string) => classes.find((c) => c.id === id)?.code ?? id.slice(0, 8);
  const posted = ops.filter((o) => o.status !== "withdrawn");

  return (
    <div className="space-y-6">
      {error && <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="rounded-md border border-success/50 bg-success/5 p-3 text-sm">{notice}</p>}

      <Card>
        <CardHeader>
          <CardTitle>Reports</CardTitle>
          <CardDescription>
            Excel or PDF, generated from posted operations. Each keeps operation numbers, dates, holders&apos; identities, quantities, nominal values,
            class characteristics and the documents behind each entry, for review under articles R228-8 and R228-9 of the Code de commerce.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Cap table and statements on</span>
              <Input type="date" aria-label="Report date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="w-44" />
            </label>
            <span>
              Cap table: <Downloads query={`type=cap_table&date=${date}`} label="Cap table" />
            </span>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Movements from (optional)</span>
              <Input type="date" aria-label="Movements from" value={from} onChange={(e) => setFrom(e.target.value)} className="w-44" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">to (optional)</span>
              <Input type="date" aria-label="Movements to" value={to} onChange={(e) => setTo(e.target.value)} className="w-44" />
            </label>
            <span>
              Registre des mouvements de titres: <Downloads query={`type=journal&from=${from}&to=${to}`} label="Registre des mouvements" />
            </span>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Account statement</span>
              <select className={select} aria-label="Statement account" value={account} onChange={(e) => setAccount(e.target.value)}>
                <option value="">(choose an account)</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.account_number}. {a.display_name}</option>
                ))}
              </select>
            </label>
            {account && <Downloads query={`type=statement&account=${account}&date=${date}`} label="Account statement" />}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Evidence ({evidence.length})</CardTitle>
          <CardDescription>
            Link a stored document (upload it in Documents first) to an operation: signed original, signature evidence, minutes. The file is
            hashed again when linked and must match its recorded SHA-256. Links are never edited; a removed link stays in the audit log.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex flex-wrap items-end gap-2">
            <select className={select} aria-label="Evidence operation" value={ev.entity_id} onChange={(e) => setEv({ ...ev, entity_id: e.target.value })}>
              <option value="">(operation)</option>
              {posted.map((o) => (
                <option key={o.id} value={o.id}>No. {o.operation_number ?? "pending"} · {o.kind} · {o.effective_date}</option>
              ))}
            </select>
            <select className={select} aria-label="Evidence document" value={ev.document_id} onChange={(e) => setEv({ ...ev, document_id: e.target.value })}>
              <option value="">(document)</option>
              {docs.map((d) => (
                <option key={d.id} value={d.id}>{d.title}</option>
              ))}
            </select>
            <select className={select} aria-label="Evidence role" value={ev.role} onChange={(e) => setEv({ ...ev, role: e.target.value })}>
              <option value="signed_original">Signed original</option>
              <option value="signature_evidence">Signature evidence</option>
              <option value="minutes">Minutes</option>
              <option value="supporting">Supporting</option>
            </select>
            <Input type="date" aria-label="Signed on" value={ev.signed_on} onChange={(e) => setEv({ ...ev, signed_on: e.target.value })} className="w-40" />
            <Input placeholder="Signers" aria-label="Signers" value={ev.signers} onChange={(e) => setEv({ ...ev, signers: e.target.value })} className="w-48" />
            <select className={select} aria-label="Signature method" value={ev.signature_method} onChange={(e) => setEv({ ...ev, signature_method: e.target.value })}>
              <option value="">(signature)</option>
              <option value="handwritten">Handwritten</option>
              <option value="electronic_simple">Electronic, simple</option>
              <option value="electronic_advanced">Electronic, advanced</option>
              <option value="electronic_qualified">Electronic, qualified</option>
            </select>
            <Input placeholder="Envelope id or where the paper is kept" aria-label="Signature reference" value={ev.signature_reference} onChange={(e) => setEv({ ...ev, signature_reference: e.target.value })} className="w-64" />
            <Button
              size="sm"
              disabled={!ev.entity_id || !ev.document_id}
              onClick={async () => {
                const body = Object.fromEntries(Object.entries({ action: "link", entity: "operation", ...ev }).filter(([, v]) => v !== ""));
                if (await run(body, "Evidence linked.")) setEv({ ...ev, entity_id: "", document_id: "" });
              }}
            >
              Link
            </Button>
          </div>
          <ul className="space-y-1">
            {evidence.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2">
                <span>
                  {e.entity === "operation" ? opLabel(e.entity_id) : `${e.entity} ${e.entity_id.slice(0, 8)}`}: {e.role.replace("_", " ")} “{e.title}”
                  {e.signed_on ? `, signed ${e.signed_on}` : ""}
                  {e.signers ? ` by ${e.signers}` : ""}
                  {e.signature_method ? ` (${e.signature_method.replace("_", " ")})` : ""}
                </span>
                <code className="text-xs text-muted-foreground">sha256 {e.sha256_at_link.slice(0, 12)}…</code>
                <Button size="sm" variant="outline" onClick={() => { const why = window.prompt("Why remove this link?"); if (why) run({ action: "remove", id: e.id, reason: why }, "Link removed."); }}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-3 border-t pt-3">
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                const r = (await run({ action: "verify" }, "Hashes checked.")) as Verify | null;
                setVerify(r);
              }}
            >
              Verify document hashes
            </Button>
            {verify && (
              <span role="status" className={verify.mismatched.length ? "text-destructive" : ""}>
                {verify.ok} of {verify.checked} documents match their recorded SHA-256.
                {verify.mismatched.map((m) => (
                  <span key={m.document_id} className="block">
                    “{m.title}”: {m.actual ? `stored file hashes to ${m.actual.slice(0, 12)}…, recorded ${m.recorded.slice(0, 12)}…` : "stored file missing"}
                  </span>
                ))}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Valuations ({valuations.filter((v) => !v.replaced).length})</CardTitle>
          <CardDescription>A dated price per unit for a class. Never edited: a correction is a new valuation that replaces the earlier one.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex flex-wrap items-end gap-2">
            <select className={select} aria-label="Valuation class" value={val.security_class_id} onChange={(e) => setVal({ ...val, security_class_id: e.target.value })}>
              <option value="">(class)</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>{c.code} · {c.name}</option>
              ))}
            </select>
            <Input type="date" aria-label="Valued on" value={val.valued_on} onChange={(e) => setVal({ ...val, valued_on: e.target.value })} className="w-40" />
            <Input type="number" min={0} step="any" placeholder="Price per unit" aria-label="Price per unit" value={val.price_per_unit} onChange={(e) => setVal({ ...val, price_per_unit: e.target.value })} className="w-36" />
            <select className={select} aria-label="Valuation method" value={val.method} onChange={(e) => setVal({ ...val, method: e.target.value })}>
              <option value="financing_round">Financing round</option>
              <option value="independent_appraisal">Independent appraisal</option>
              <option value="board_decision">Board decision</option>
              <option value="formula">Formula</option>
              <option value="transaction">Transaction</option>
              <option value="other">Other</option>
            </select>
            <Input placeholder="Basis (resolution, report...)" aria-label="Valuation basis" value={val.basis} onChange={(e) => setVal({ ...val, basis: e.target.value })} className="w-56" />
            <select className={select} aria-label="Replaces valuation" value={val.replaces_id} onChange={(e) => setVal({ ...val, replaces_id: e.target.value })}>
              <option value="">(new)</option>
              {valuations.filter((v) => !v.replaced).map((v) => (
                <option key={v.id} value={v.id}>Replaces {classCode(v.security_class_id)} {v.valued_on}</option>
              ))}
            </select>
            <Button
              size="sm"
              disabled={!val.security_class_id || val.price_per_unit === ""}
              onClick={async () => {
                const body = Object.fromEntries(Object.entries({ action: "valuation", ...val, price_per_unit: Number(val.price_per_unit) }).filter(([, v]) => v !== ""));
                if (await run(body, "Valuation recorded.")) setVal({ ...val, price_per_unit: "", basis: "", replaces_id: "" });
              }}
            >
              Record
            </Button>
          </div>
          <table className="w-full">
            <thead className="text-left text-xs text-muted-foreground">
              <tr><th className="p-1">Class</th><th className="p-1">Valued on</th><th className="p-1">Per unit</th><th className="p-1">Method</th><th className="p-1">Basis</th></tr>
            </thead>
            <tbody>
              {valuations.map((v) => (
                <tr key={v.id} className={`border-t ${v.replaced ? "text-muted-foreground line-through" : ""}`}>
                  <td className="p-1">{classCode(v.security_class_id)}</td>
                  <td className="p-1">{v.valued_on}</td>
                  <td className="p-1">{v.price_per_unit.toLocaleString("fr-FR")} {v.currency}</td>
                  <td className="p-1">{v.method.replace("_", " ")}</td>
                  <td className="p-1">{v.basis}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
