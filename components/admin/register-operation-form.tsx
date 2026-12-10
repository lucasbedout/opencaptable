"use client";

// Admin: record one register operation, laid out as the movement it records: what leaves on the
// left, what arrives on the right, the terms below. Posting goes through the parent (one request,
// one DB transaction); nothing here holds a company figure.
import { useState, type ReactNode } from "react";
import { ArrowRight, ChevronRight, Loader2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InfoHint } from "@/components/ui/info-hint";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { INSTRUMENT_LABELS, type InstrumentKind } from "@/lib/instruments";

type Account = { id: string; account_number: number; display_name: string };
type SecClass = { id: string; code: string; kind: InstrumentKind; category: "share" | "right"; exercise_ratio_numerator: number | null };
type Pool = { id: string; name: string };
type Option = { id: string; label: string };

const KINDS = ["issuance", "transfer", "conversion", "exercise", "split", "cancellation"] as const;
type Kind = (typeof KINDS)[number];
const KIND_LABELS: Record<Kind, string> = { issuance: "Issuance", transfer: "Transfer", conversion: "Conversion", exercise: "Exercise", split: "Split", cancellation: "Cancellation" };

const today = () => new Date().toISOString().slice(0, 10);
const SELECT =
  "h-8 w-full min-w-0 rounded-xl border border-control-edge bg-background px-2 text-sm transition-[border-color,box-shadow] duration-150 hover:border-control-edge-strong focus-visible:border-focus focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/40";
const LABEL = "flex min-w-0 flex-col gap-1.5 text-xs text-muted-foreground";

export function RegisterOperationForm({
  accounts,
  classes,
  pools,
  onSubmit,
}: {
  accounts: Account[];
  classes: SecClass[];
  pools: Pool[];
  onSubmit: (operation: Record<string, unknown>, reason?: string) => Promise<boolean>;
}) {
  const [kind, setKind] = useState<Kind>("issuance");
  const [f, setF] = useState<Record<string, string>>({ effective_date: today(), rounding: "down" });
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  const n = (k: string) => (f[k] ? Number(f[k]) : undefined);

  const acc: Option[] = accounts.map((a) => ({ id: a.id, label: `${a.account_number}. ${a.display_name}` }));
  const cls = (filter?: (c: SecClass) => boolean): Option[] => classes.filter(filter ?? (() => true)).map((c) => ({ id: c.id, label: `${c.code} (${INSTRUMENT_LABELS[c.kind]})` }));
  const isShare = (c: SecClass) => c.category === "share";
  const isRight = (c: SecClass) => c.category === "right";

  // An exercise follows the right's own terms unless it is an adjustment, or the right has none.
  const adjusted = kind === "exercise" && f.adjustment === "yes";
  const noTerms = kind === "exercise" && !!f.class_id && classes.find((c) => c.id === f.class_id)?.exercise_ratio_numerator == null;
  const ownRatio = kind === "conversion" || adjusted || noTerms;
  const needsReason = (!!f.effective_date && f.effective_date < today()) || adjusted;

  const build = (): Record<string, unknown> => {
    const common = { kind, effective_date: f.effective_date, description: f.description || undefined, unit_price: n("unit_price"), source_document: f.source_document || undefined };
    const pool = f.pool_id ? { pool_id: f.pool_id } : {};
    switch (kind) {
      case "issuance":
      case "cancellation":
        return { ...common, lines: [{ account_id: f.account_id, security_class_id: f.class_id, quantity: n("quantity"), ...pool }] };
      case "transfer":
        return { ...common, from_account_id: f.account_id, to_account_id: f.to_account_id, security_class_id: f.class_id, quantity: n("quantity") };
      case "conversion":
      case "exercise":
        return {
          ...common,
          from_class_id: f.class_id,
          to_class_id: f.to_class_id,
          ...(ownRatio ? { ratio_numerator: n("ratio_numerator"), ratio_denominator: n("ratio_denominator") } : {}),
          rounding: f.rounding,
          holders: [{ account_id: f.account_id, quantity: n("quantity"), ...pool }],
          ...(kind === "exercise" ? { pending: f.pending === "yes", adjustment: adjusted } : {}),
        };
      case "split":
        return { ...common, security_class_id: f.class_id, ratio_numerator: n("ratio_numerator"), ratio_denominator: n("ratio_denominator"), rounding: f.rounding, nominal_value_after: n("nominal_value_after") };
    }
  };

  const pick = (k: string, label: string, list: Option[], className = "") => (
    <label className={`${LABEL} ${className}`}>
      {label}
      <select aria-label={label} value={f[k] ?? ""} onChange={set(k)} className={`${SELECT} text-foreground`}>
        <option value="">Choose</option>
        {list.map((x) => (
          <option key={x.id} value={x.id}>{x.label}</option>
        ))}
      </select>
    </label>
  );
  // Inside a From or To box the box's caption is the label, so the select carries only a name.
  const bare = (k: string, name: string, list: Option[]) => (
    <select aria-label={name} value={f[k] ?? ""} onChange={set(k)} className={SELECT}>
      <option value="">{name}</option>
      {list.map((x) => (
        <option key={x.id} value={x.id}>{x.label}</option>
      ))}
    </select>
  );
  const field = (k: string, label: string, opts: { type?: string; className?: string; placeholder?: string } = {}) => (
    <label className={`${LABEL} ${opts.className ?? ""}`}>
      {label}
      <Input aria-label={label} type={opts.type ?? "text"} value={f[k] ?? ""} onChange={set(k)} placeholder={opts.placeholder} className={`text-foreground ${opts.type === "number" ? "text-right tabular-nums" : ""}`} />
    </label>
  );
  const count = (k: string, name: string, unit: string) => (
    <span className="flex items-center gap-2 text-xs text-muted-foreground">
      <Input aria-label={name} type="number" value={f[k] ?? ""} onChange={set(k)} placeholder="1" className="w-20 text-right tabular-nums text-foreground" />
      {unit}
    </span>
  );
  const fixed = (text: string) => <span className="flex h-8 items-center text-muted-foreground">{text}</span>;
  const rounding = (
    <label className={LABEL}>
      Rounding
      <select aria-label="Rounding" value={f.rounding} onChange={set("rounding")} className={`${SELECT} text-foreground`}>
        <option value="down">Down</option>
        <option value="nearest">Nearest</option>
        <option value="up">Up</option>
      </select>
    </label>
  );
  const ratio = (
    <div className={`${LABEL} sm:col-span-2`}>
      Ratio
      <span className="flex items-center gap-2">
        {count("ratio_numerator", "New shares", "new for")}
        {count("ratio_denominator", "Per units", "old")}
      </span>
    </div>
  );
  const quantity = field("quantity", "Quantity", { type: "number", placeholder: "0" });
  const date = field("effective_date", "Effective date", { type: "date" });
  const pool = pools.length > 0 ? pick("pool_id", "Pool", pools.map((p) => ({ id: p.id, label: p.name }))) : null;

  const flow: Record<Kind, { from: ReactNode; to: ReactNode; terms: ReactNode }> = {
    issuance: { from: fixed("New securities"), to: bare("account_id", "Holder", acc), terms: <>{pick("class_id", "Class", cls())}{quantity}{date}{pool}</> },
    transfer: { from: bare("account_id", "Holder", acc), to: bare("to_account_id", "Holder", acc), terms: <>{pick("class_id", "Class", cls())}{quantity}{date}</> },
    conversion: { from: bare("class_id", "Class", cls()), to: bare("to_class_id", "Class", cls(isShare)), terms: <>{pick("account_id", "Holder", acc, "sm:col-span-2")}{quantity}{date}{ratio}{rounding}</> },
    exercise: {
      from: bare("class_id", "Right", cls(isRight)),
      to: bare("to_class_id", "Class", cls(isShare)),
      terms: (
        <>
          {pick("account_id", "Holder", acc, "sm:col-span-2")}
          {quantity}
          {date}
          {pool}
          <label className={LABEL}>
            Status
            <select aria-label="Exercise status" value={f.pending ?? "no"} onChange={set("pending")} className={`${SELECT} text-foreground`}>
              <option value="no">Completed</option>
              <option value="yes">Pending proof</option>
            </select>
          </label>
          <label className={`${LABEL} ${pool ? "sm:col-span-2" : ""}`}>
            Ratio from
            <select aria-label="Exercise ratio" value={f.adjustment ?? "no"} onChange={set("adjustment")} className={`${SELECT} text-foreground`}>
              <option value="no">The right&apos;s terms</option>
              <option value="yes">An adjustment</option>
            </select>
          </label>
          {ownRatio && ratio}
          {ownRatio && rounding}
        </>
      ),
    },
    split: {
      from: count("ratio_denominator", "Old shares", "old"),
      to: count("ratio_numerator", "New shares", "new"),
      terms: <>{pick("class_id", "Class", cls(isShare), "sm:col-span-2")}{date}{field("nominal_value_after", "New nominal value", { type: "number", placeholder: "0,00" })}{rounding}</>,
    },
    cancellation: { from: bare("account_id", "Holder", acc), to: fixed("Cancelled"), terms: <>{pick("class_id", "Class", cls())}{quantity}{date}{pool}</> },
  };
  const { from, to, terms } = flow[kind];

  return (
    <Card className="overflow-hidden text-sm">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <h3 className="mr-auto flex items-center gap-2 font-medium">
          Record an operation
          <InfoHint text="You are the approver. All sides post together, and the register refuses anything that would leave a holder negative on any date." />
        </h3>
        <Tabs value={kind} onValueChange={(v) => setKind(v as Kind)} className="w-auto max-w-full overflow-x-auto">
          <TabsList aria-label="Kind" className="h-7 rounded-[10px] p-[3px]">
            {KINDS.map((k) => (
              <TabsTrigger key={k} value={k} aria-pressed={kind === k} className="h-[22px] rounded-[7px] px-2.5 py-0 text-xs">{KIND_LABELS[k]}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <div className="border-t border-line p-4">
        <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_32px_minmax(0,1fr)]">
          <Side caption="From">{from}</Side>
          <div className="flex h-6 items-center justify-center text-neutral-40 sm:h-auto" aria-hidden>
            <ArrowRight className="size-4 rotate-90 sm:rotate-0" />
          </div>
          <Side caption="To">{to}</Side>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
          {terms}
          {needsReason && field("reason", "Reason", { className: "col-span-full", placeholder: adjusted ? "Why the ratio is adjusted" : "Why this is backdated" })}
        </div>
        <details className="group mt-4 border-t border-line pt-3">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-3 transition-transform duration-150 group-open:rotate-90" />
            {kind === "split" ? "Note and source" : "Price, note and source"}
          </summary>
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            {kind !== "split" && field("unit_price", "Price per unit", { type: "number", placeholder: "0,00" })}
            {field("description", "Note", { className: "sm:col-span-2" })}
            {field("source_document", "Source document", { className: kind === "split" ? "sm:col-span-2" : "" })}
          </div>
        </details>
      </div>

      <div className="flex justify-end border-t border-line px-4 py-3">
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
      </div>
    </Card>
  );
}

function Side({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-neutral-3 p-3">
      <span className="text-xs font-medium text-muted-foreground">{caption}</span>
      {children}
    </div>
  );
}
