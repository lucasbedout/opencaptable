"use client";

// The register's cap table, read by class: shares then rights, each class opening on its holders.
// Figures come from the server at run time (CapTable); nothing here computes a company figure.
import { useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { CapTable } from "@/lib/register/ledger";
import { AVAILABLE_ROW_ID, capTableView, type CapBasis, type CapRow } from "@/lib/register/cap-table-view";

type PostedOperation = { id: string; operation_number: number | null; kind: string; effective_date: string };

const num = (n: number) => n.toLocaleString("fr-FR");
const pct = (part: number | null) => (part === null ? "–" : `${(part * 100).toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`);

// Greens for shares, blues for rights; the steps repeat past the fourth class of a kind.
const SHADES = {
  share: ["var(--color-primary-dark)", "var(--color-status-success)", "color-mix(in srgb, var(--color-primary-default) 45%, transparent)", "color-mix(in srgb, var(--color-primary-default) 22%, transparent)"],
  right: ["var(--color-extra-voip-dark)", "var(--color-extra-voip)", "color-mix(in srgb, var(--color-extra-voip) 45%, transparent)", "color-mix(in srgb, var(--color-extra-voip) 22%, transparent)"],
};
const AVAILABLE_SHADE = "var(--color-neutral-20)";

const GRID = "grid grid-cols-[16px_minmax(0,1fr)_104px_64px] items-center gap-x-4 px-4 sm:grid-cols-[16px_minmax(0,1fr)_72px_112px_72px]";
const NUM = "text-right tabular-nums";
const HOLDERS = `${NUM} hidden sm:block`;

export function RegisterCapTable({
  table,
  accountName,
  operations,
  date,
  around,
  loading,
  onDate,
  onAround,
}: {
  table: CapTable | null;
  accountName: Record<string, string>;
  operations: PostedOperation[];
  date: string;
  around: string;
  loading: boolean;
  onDate: (date: string) => void;
  onAround: (cut: string) => void;
}) {
  const [basis, setBasis] = useState<CapBasis>("fully_diluted");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const view = useMemo(() => (table ? capTableView(table, basis) : null), [table, basis]);
  const shade = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of view?.groups ?? []) {
      let i = 0;
      for (const r of g.rows) m.set(r.id, r.id === AVAILABLE_ROW_ID ? AVAILABLE_SHADE : SHADES[g.category][i++ % 4]);
    }
    return m;
  }, [view]);
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const rows = view?.groups.flatMap((g) => g.rows) ?? [];

  return (
    <Card className="overflow-hidden text-sm">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <h3 className="mr-auto font-medium">Cap table</h3>
        <Tabs value={basis} onValueChange={(v) => setBasis(v as CapBasis)} className="w-auto">
          <TabsList aria-label="Basis" className="h-7 rounded-[10px] p-[3px]">
            <TabsTrigger value="fully_diluted" aria-pressed={basis === "fully_diluted"} className="h-[22px] rounded-[7px] px-2.5 py-0 text-xs">Fully diluted</TabsTrigger>
            <TabsTrigger value="issued" aria-pressed={basis === "issued"} className="h-[22px] rounded-[7px] px-2.5 py-0 text-xs">Issued</TabsTrigger>
          </TabsList>
        </Tabs>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          As of
          <Input type="date" aria-label="As of" value={date} onChange={(e) => e.target.value && onDate(e.target.value)} className="h-7 w-auto rounded-[10px] px-2 text-xs text-foreground" />
        </label>
        <select
          aria-label="Around operation"
          value={around}
          onChange={(e) => onAround(e.target.value)}
          className="h-7 max-w-44 rounded-[10px] border border-control-edge bg-background px-2 text-xs hover:border-control-edge-strong focus-visible:border-focus focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/40"
        >
          <option value="">End of day</option>
          {operations.map((o) => (
            <optgroup key={o.id} label={`No. ${o.operation_number} ${o.kind} ${o.effective_date}`}>
              <option value={`before=${o.id}`}>Before no. {o.operation_number}</option>
              <option value={`after=${o.id}`}>After no. {o.operation_number}</option>
            </optgroup>
          ))}
        </select>
      </div>

      {view && (
        <div className={`transition-opacity duration-150 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
          {view.total === 0 && rows.length === 0 ? (
            <p className="border-t border-line px-4 py-6 text-muted-foreground">No holdings on this date</p>
          ) : (
            <>
              <div className="border-t border-line px-4 pb-5 pt-4">
                <div className="mb-4 flex gap-8">
                  <Figure label={basis === "issued" ? "Issued shares" : "Fully diluted"} value={num(view.total)} strong />
                  <Figure label="Holders" value={num(view.holders)} />
                </div>
                <div className="flex h-2 gap-0.5" role="img" aria-label={rows.filter((r) => r.shares).map((r) => `${r.name} ${pct(r.part)}`).join(", ")}>
                  {rows.filter((r) => r.shares).map((r) => (
                    <i key={r.id} title={r.name} className="block h-full min-w-0.5 rounded-[2px]" style={{ flex: r.shares ?? 0, background: shade.get(r.id) }} />
                  ))}
                </div>
              </div>

              <div className={`${GRID} h-8 border-t border-line text-xs text-muted-foreground`}>
                <span />
                <span>Class</span>
                <span className={HOLDERS}>Holders</span>
                <span className={NUM}>Quantity</span>
                <span className={NUM}>Ownership</span>
              </div>
              {view.groups.map((g) => (
                <div key={g.category}>
                  {basis === "fully_diluted" && (
                    <div className={`${GRID} h-7 border-t border-line bg-neutral-3 text-xs text-muted-foreground`}>
                      <span />
                      <span className="font-medium">{g.category === "share" ? "Shares" : "Rights"}</span>
                      <span className={HOLDERS} />
                      <span className={NUM}>{num(g.shares)}</span>
                      <span className={NUM}>{pct(g.part)}</span>
                    </div>
                  )}
                  {g.rows.map((r) => (
                    <ClassRow key={r.id} row={r} shade={shade.get(r.id)} open={open.has(r.id)} onToggle={() => toggle(r.id)} accountName={accountName} />
                  ))}
                </div>
              ))}
              <div className={`${GRID} h-10 border-t border-line font-medium`}>
                <span />
                <span>Total</span>
                <span className={HOLDERS}>{num(view.holders)}</span>
                <span className={NUM}>{num(view.total)}</span>
                <span className={NUM}>{view.total === 0 ? "–" : "100 %"}</span>
              </div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

function Figure({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-1 tabular-nums ${strong ? "font-medium" : ""}`}>{value}</div>
    </div>
  );
}

function ClassRow({ row, shade, open, onToggle, accountName }: { row: CapRow; shade?: string; open: boolean; onToggle: () => void; accountName: Record<string, string> }) {
  const cells = (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <i className="block size-2 flex-none rounded-[2px]" style={{ background: shade }} />
        <span className="truncate font-medium">{row.name}</span>
        {row.retired && <span className="flex-none text-xs text-muted-foreground">Retired</span>}
      </span>
      <span className={`${HOLDERS} text-muted-foreground`}>{row.holders === null ? "" : num(row.holders)}</span>
      <span className={NUM}>{num(row.quantity)}</span>
      <span className={NUM} title={row.part === null ? "Share count set at conversion" : undefined}>{pct(row.part)}</span>
    </>
  );
  if (row.holdings.length === 0)
    return (
      <div className={`${GRID} h-10 border-t border-line`}>
        <span />
        {cells}
      </div>
    );
  return (
    <div className="border-t border-line">
      <button type="button" aria-expanded={open} onClick={onToggle} className={`${GRID} h-10 w-full text-left hover:bg-neutral-alpha-5 focus-visible:bg-neutral-alpha-5 focus-visible:outline-none`}>
        <ChevronRight className={`size-3.5 text-muted-foreground transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
        {cells}
      </button>
      {open && (
        <div className="pb-2">
          {row.holdings.map((h) => (
            <div key={h.account_id} className={`${GRID} h-7 text-xs`}>
              <span />
              <span className="truncate pl-4 text-muted-foreground">{accountName[h.account_id] ?? h.account_id.slice(0, 8)}</span>
              <span className={HOLDERS} />
              <span className={NUM}>{num(h.quantity)}</span>
              <span className={`${NUM} text-muted-foreground`}>{pct(h.part)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
