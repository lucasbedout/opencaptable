"use client";

// One holder's equity: summary, vesting curve, grants, documents, other movements. The holder's own
// page and the admin's page for that holder show these same parts, so both read the same figures.
// Every figure comes in as a prop, computed on the server (lib/register/holder-equity.server.ts).
import { useEffect, useState, type ReactNode } from "react";
import { useTheme } from "next-themes";
import { ChevronRight, FileText } from "lucide-react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { planFormat } from "@/app/admin/plans/format";
import { useBrand } from "@/components/company-brand";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { chartConfig, getChartColors } from "@/lib/chart-config";
import { formatDateOnly } from "@/lib/date-only";
import type { HolderEquity, HolderGrant, HolderMovement } from "@/lib/register/holder-equity";

function useFormat() {
  const brand = useBrand();
  const f = planFormat(brand);
  const money = (n: number) => {
    try {
      return new Intl.NumberFormat(brand.locale, { style: "currency", currency: brand.currency, maximumFractionDigits: 0 }).format(n);
    } catch {
      return f.number(Math.round(n));
    }
  };
  return { ...f, money, date: (d: string) => formatDateOnly(d, f.locale) };
}

export function PendingTag({ children = "Pending signature" }: { children?: ReactNode }) {
  return <span className="inline-flex items-center whitespace-nowrap rounded-md bg-status-warning-light px-1.5 py-0.5 text-xs font-medium text-status-warning-dark">{children}</span>;
}

export function EquitySummary({ equity }: { equity: HolderEquity }) {
  const f = useFormat();
  if (equity.grants.length === 0) return null;
  const share = equity.granted > 0 ? Math.floor((equity.vested / equity.granted) * 100) : 0;
  const hasTerms = equity.grants.some((g) => g.vesting);
  const tiles: { label: string; value: string; note?: string }[] = [
    { label: "Held", value: f.number(equity.held) },
    { label: "Vested", value: hasTerms ? f.number(equity.vested) : f.dash, note: hasTerms ? `${share}%` : undefined },
    { label: "Next vesting", value: equity.next ? `+${f.number(equity.next.quantity)}` : f.dash, note: equity.next ? f.date(equity.next.date) : undefined },
  ];
  if (equity.gain && hasTerms) tiles.push({ label: "Vested gain before tax", value: f.money(equity.gain.value), note: `at ${f.price(equity.gain.sharePrice)} per share` });
  return (
    <Card>
      <dl className={`grid grid-cols-2 gap-x-4 gap-y-5 p-5 ${tiles.length > 3 ? "sm:grid-cols-4" : "sm:grid-cols-3"}`}>
        {tiles.map((t) => (
          <div key={t.label}>
            <dt className="text-xs text-muted-foreground">{t.label}</dt>
            <dd className="mt-1 flex flex-wrap items-baseline gap-x-2 tabular-nums">
              <span className="text-xl font-semibold tracking-tight text-foreground">{t.value}</span>
              {t.note && <span className="text-xs text-muted-foreground">{t.note}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export function VestedCurve({ equity }: { equity: HolderEquity }) {
  const f = useFormat();
  const { resolvedTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [view, setView] = useState("chart");
  useEffect(() => setMounted(true), []);
  const { curve, today } = equity;
  if (curve.length < 2) return null;

  const colors = getChartColors(resolvedTheme === "dark");
  const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
  // Past and scheduled share the point of today, so the line does not break there.
  const data = curve.map((p) => ({ ...p, t: ms(p.date), past: p.date <= today ? p.vested : null, scheduled: p.date >= today ? p.vested : null }));
  const first = data[0].t;
  const last = data[data.length - 1].t;
  const now = ms(today);
  const years: number[] = [];
  for (let y = new Date(first).getUTCFullYear(); Date.UTC(y, 0, 1) <= last; y++) if (Date.UTC(y, 0, 1) >= first) years.push(Date.UTC(y, 0, 1));
  const at = (t: number) => data.filter((p) => p.t <= t).at(-1)!.vested;
  const rows = [...new Set([...years, now, last])].sort((a, b) => a - b).map((t) => ({ date: new Date(t).toISOString().slice(0, 10), vested: at(t) }));
  const compact = (n: number) => new Intl.NumberFormat(f.locale, { notation: "compact", maximumFractionDigits: 1 }).format(n);

  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium tracking-tight">Vested over time</h2>
        <Tabs value={view} onValueChange={setView} className="w-auto">
          <TabsList>
            <TabsTrigger value="chart">Chart</TabsTrigger>
            <TabsTrigger value="table">Table</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <div className="h-60 overflow-y-auto">
        {view === "table" ? (
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="pb-1.5 font-normal">Date</th>
                <th className="pb-1.5 text-right font-normal">Vested</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.date} className="border-t border-line">
                  <td className="py-[7px]">{r.date === today ? `Today, ${f.date(r.date)}` : f.date(r.date)}</td>
                  <td className="py-[7px] text-right tabular-nums">{f.number(r.vested)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : mounted ? (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 16, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid stroke={colors.grid} strokeOpacity={chartConfig.grid.strokeOpacity} vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={[first, last]}
                ticks={years}
                tickFormatter={(t: number) => String(new Date(t).getUTCFullYear())}
                tick={{ fontSize: chartConfig.style.fontSize, fill: colors.text }}
                tickLine={chartConfig.axis.tickLine}
                axisLine={chartConfig.axis.axisLine}
                dy={6}
              />
              <YAxis tickFormatter={compact} tick={{ fontSize: chartConfig.style.fontSize, fill: colors.text }} tickLine={chartConfig.axis.tickLine} axisLine={chartConfig.axis.axisLine} width={40} allowDecimals={false} />
              <Tooltip
                cursor={{ stroke: colors.muted, strokeDasharray: chartConfig.tooltip.cursor.strokeDasharray }}
                content={({ active, payload }) => {
                  const p = active && payload?.[0] ? (payload[0].payload as (typeof data)[number]) : null;
                  if (!p) return null;
                  return (
                    <div className="rounded-lg bg-popover p-2.5 text-xs shadow-lg ring-1 ring-surface-ring">
                      <p className="mb-1 font-medium text-popover-foreground">{f.date(p.date)}</p>
                      <p className="text-muted-foreground">
                        {p.date <= today ? "Vested" : "Scheduled"} <span className="tabular-nums text-popover-foreground">{f.number(p.vested)}</span>
                      </p>
                    </div>
                  );
                }}
              />
              <Area type="stepAfter" dataKey="past" stroke={colors.primary} strokeWidth={2} fill={colors.primary} fillOpacity={0.14} isAnimationActive={false} dot={false} activeDot={false} />
              <Line type="stepAfter" dataKey="scheduled" stroke={colors.primary} strokeWidth={2} strokeDasharray="4 4" dot={false} activeDot={false} isAnimationActive={false} />
              {now >= first && now <= last && (
                <ReferenceLine
                  x={now}
                  stroke={colors.muted}
                  label={{ value: "Today", position: (now - first) / (last - first) > 0.85 ? "insideTopRight" : "insideTopLeft", fill: colors.text, fontSize: 11 }}
                />
              )}
              {now >= first && now <= last && <ReferenceDot x={now} y={equity.vested} r={4} fill={colors.primary} stroke={colors.background} strokeWidth={2} />}
            </ComposedChart>
          </ResponsiveContainer>
        ) : null}
      </div>
    </Card>
  );
}

export function DocumentLink({ id, title, note }: { id: string; title: string; note?: string }) {
  return (
    <a href={`/api/documents/${id}`} target="_blank" rel="noreferrer" className="-mx-2 flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] hover:bg-muted">
      <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {note && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{note}</span>}
    </a>
  );
}

function Grant({ grant: g, today, action }: { grant: HolderGrant; today: string; action?: ReactNode }) {
  const f = useFormat();
  const v = g.vesting;
  const share = g.vested !== null && g.quantity > 0 ? Math.round((g.vested / g.quantity) * 100) : 0;
  const steps: { label: string; date: string | null; done: boolean }[] = [
    { label: "Granted", date: g.grantedOn, done: true },
  ];
  if (g.signed || !g.returned) steps.push({ label: "Signed", date: g.signedOn, done: g.signed });
  // Vesting that stopped before the cliff never had a first vesting.
  if (v && !g.returned && (!v.stoppedOn || v.firstVesting <= v.stoppedOn)) steps.push({ label: "First vesting", date: v.firstVesting, done: v.firstVesting <= today });
  if (v && !g.returned) steps.push(v.stoppedOn ? { label: "Vesting ended", date: v.stoppedOn, done: v.stoppedOn <= today } : { label: "Fully vested", date: v.fullyVested, done: v.fullyVested <= today });
  const terms: [string, string][] = [["Exercise price", f.price(g.exercisePrice)]];
  if (v) terms.push(["Vesting start", f.date(v.start)], ["Vesting", v.totalMonths === 0 ? "Vested at the start" : `${v.totalMonths} months, ${v.cliffMonths}-month cliff`]);
  else terms.push(["Vesting", "Not recorded"]);

  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-3.5 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus/50 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{g.plan}</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">{g.returned ? "Returned" : !g.signed ? <PendingTag /> : g.signedOn ? `Signed ${f.date(g.signedOn)}` : "Signed"}</span>
        </span>
        <span className="text-right text-sm font-medium tabular-nums">{f.number(g.quantity)}</span>
        <span className="hidden w-40 sm:block">
          {g.vested !== null && (
            <>
              <span className="block h-1.5 overflow-hidden rounded-full bg-muted">
                <span className="block h-full rounded-full bg-chart-1" style={{ width: `${share}%` }} />
              </span>
              <span className="mt-1 block text-right text-xs tabular-nums text-muted-foreground">{f.number(g.vested)} vested</span>
            </>
          )}
        </span>
      </summary>
      <div className="grid gap-6 px-5 pb-5 pl-12 pt-1 sm:grid-cols-2">
        <div>
          <h3 className="mb-1.5 text-xs text-muted-foreground">Terms</h3>
          <dl className="text-[13px]">
            {terms.map(([k, x]) => (
              <div key={k} className="flex justify-between gap-4 border-t border-line py-[7px] first:border-t-0">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="text-right tabular-nums">{x}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div>
          <h3 className="mb-1.5 text-xs text-muted-foreground">History</h3>
          <ol className="text-[13px]">
            {steps.map((s) => (
              <li key={s.label} className="flex items-center gap-2.5 py-[7px]">
                <span className={`size-2 shrink-0 rounded-full ${s.done ? "bg-chart-1" : "ring-1 ring-inset ring-neutral-40"}`} />
                <span className="flex-1">{s.label}</span>
                {s.date ? <time className="tabular-nums text-muted-foreground">{f.date(s.date)}</time> : s.done ? null : <PendingTag>Pending</PendingTag>}
              </li>
            ))}
          </ol>
        </div>
        {(g.documents.length > 0 || action) && (
          <div className="sm:col-span-2">
            {g.documents.length > 0 && <h3 className="mb-1 text-xs text-muted-foreground">Documents</h3>}
            {g.documents.map((d) => (
              <DocumentLink key={d.id} id={d.id} title={d.title} />
            ))}
            {action}
          </div>
        )}
      </div>
    </details>
  );
}

export function GrantsList({ equity, action }: { equity: HolderEquity; action?: (grant: HolderGrant) => ReactNode }) {
  if (equity.grants.length === 0) return null;
  return (
    <Card className="overflow-hidden">
      <h2 className="px-5 pb-2 pt-5 text-sm font-medium tracking-tight">Grants</h2>
      <div className="divide-y divide-line">
        {equity.grants.map((g) => (
          <Grant key={g.lineId} grant={g} today={equity.today} action={action?.(g)} />
        ))}
      </div>
    </Card>
  );
}

const MOVEMENT: Record<HolderMovement["kind"], string> = { return: "Returned", forfeit: "Forfeited", exercise: "Exercised" };

/** Rights given back or exercised, and shares held. Nothing when there are none. */
export function OtherHoldings({ equity }: { equity: HolderEquity }) {
  const f = useFormat();
  return (
    <>
      {equity.movements.length > 0 && (
        <Card className="p-5">
          <h2 className="mb-2 text-sm font-medium tracking-tight">Returned and exercised</h2>
          <ul className="text-[13px]">
            {equity.movements.map((m, i) => (
              <li key={i} className="flex gap-4 border-t border-line py-[7px] first:border-t-0">
                <span className="w-24 tabular-nums text-muted-foreground">{f.date(m.date)}</span>
                <span className="min-w-0 flex-1 truncate">
                  {m.quantity > 0 ? "Correction" : MOVEMENT[m.kind]}, {m.plan}
                </span>
                <span className="tabular-nums">
                  {m.quantity > 0 ? "+" : "−"}
                  {f.number(Math.abs(m.quantity))}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {equity.shares.length > 0 && (
        <Card className="p-5">
          <h2 className="mb-2 text-sm font-medium tracking-tight">Shares</h2>
          <ul className="text-[13px]">
            {equity.shares.map((s) => (
              <li key={s.name} className="flex justify-between gap-4 border-t border-line py-[7px] first:border-t-0">
                <span>{s.name}</span>
                <span className="tabular-nums">{f.number(s.quantity)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
