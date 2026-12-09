"use client";

// Company overview on the home page, for admins only. Renders what the server computed
// (lib/register/overview.ts via overview.server.ts): no figure is fetched or derived here.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { TriangleAlert } from "lucide-react";
import { Area, ComposedChart, Line, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from "recharts";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Hint } from "@/components/ui/hint";
import { useBrand } from "@/components/company-brand";
import { chartConfig, getChartColors } from "@/lib/chart-config";
import { formatDateOnly, formatYearMonth } from "@/lib/date-only";
import { formatCompactMoney } from "@/lib/dashboard";
import type { CompanyOverview, OwnershipGroup, OwnershipView, RoundRow, VestingView } from "@/lib/register/overview";

const DASH = "—";

const GROUPS: Record<OwnershipGroup, { label: string; color: string }> = {
  founder: { label: "Founders", color: "bg-chart-1" },
  investor: { label: "Investors", color: "bg-chart-2" },
  employee: { label: "Employees", color: "bg-chart-3" },
  other: { label: "Other", color: "bg-neutral-50" },
  pool: { label: "Unallocated pool", color: "bg-neutral-30" },
};

function useFormat() {
  const { locale, currency } = useBrand();
  const number = (n: number) => new Intl.NumberFormat(locale).format(n);
  const money = (n: number | null) => (n === null ? DASH : formatCompactMoney(n, locale, currency));
  const price = (n: number | null) => {
    if (n === null) return DASH;
    try {
      return new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 }).format(n);
    } catch {
      return new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }).format(n);
    }
  };
  const percent = (n: number) => `${n.toFixed(1)}%`;
  return { locale, number, money, price, percent };
}

export function CompanyOverviewSection({ overview }: { overview: CompanyOverview }) {
  return (
    <section className="space-y-3" aria-labelledby="company-overview-title">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="company-overview-title" className="text-lg font-semibold tracking-tight text-foreground">
          Company overview
        </h2>
        {overview.planCount > 0 && (
          <Link href="/admin/plans" className="text-sm text-muted-foreground hover:text-foreground">
            Share plans
          </Link>
        )}
      </div>
      <OverviewFigures figures={overview.figures} />
      <OwnershipCard ownership={overview.ownership} />
      {overview.rounds.length > 0 && <FundingRoundsCard rounds={overview.rounds} />}
      {overview.vesting && <VestingCard vesting={overview.vesting} />}
    </section>
  );
}

function OverviewFigures({ figures }: { figures: CompanyOverview["figures"] }) {
  const f = useFormat();
  const tiles = [
    { label: "Fully diluted shares", value: f.number(figures.fullyDilutedShares) },
    { label: "Shareholders", value: f.number(figures.shareholders) },
    { label: "Post-money valuation", value: f.money(figures.postMoneyValuation) },
    { label: "Total raised", value: f.money(figures.totalRaised) },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} className="flex flex-col-reverse rounded-lg border border-border/50 bg-card/50 p-3 text-center">
          <p className="text-xs text-muted-foreground">{t.label}</p>
          <p className="text-xl font-semibold text-primary tabular-nums">{t.value}</p>
        </div>
      ))}
    </div>
  );
}

function OwnershipCard({ ownership }: { ownership: CompanyOverview["ownership"] }) {
  const [basis, setBasis] = useState<"fullyDiluted" | "issued">("fullyDiluted");
  const view: OwnershipView = ownership[basis];
  const f = useFormat();
  const max = Math.max(view.top[0]?.shares ?? 0, view.rest?.shares ?? 0, 1);
  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium tracking-tight">Ownership</h3>
        <Tabs value={basis} onValueChange={(v) => setBasis(v as typeof basis)} className="w-auto">
          <TabsList aria-label="Basis">
            <TabsTrigger value="fullyDiluted" aria-pressed={basis === "fullyDiluted"}>Fully diluted</TabsTrigger>
            <TabsTrigger value="issued" aria-pressed={basis === "issued"}>Issued</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      {view.total > 0 ? (
        <>
          <div className="flex h-5 gap-0.5 overflow-hidden rounded" role="img" aria-label={view.groups.map((g) => `${GROUPS[g.group].label} ${f.percent(g.pct)}`).join(", ")}>
            {view.groups.map((g) => (
              <div key={g.group} className={`${GROUPS[g.group].color} transition-[width] duration-200`} style={{ width: `${g.pct}%` }} />
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {view.groups.map((g) => (
              <span key={g.group} className="flex items-center gap-1.5">
                <i className={`inline-block size-2.5 rounded-[2px] ${GROUPS[g.group].color}`} />
                {GROUPS[g.group].label} {f.percent(g.pct)}
              </span>
            ))}
          </div>
          <table className="mt-3.5 w-full border-collapse text-[13px]">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="pb-1.5 font-normal">Shareholder</th>
                <th className="hidden w-[38%] pb-1.5 sm:table-cell" aria-hidden />
                <th className="pb-1.5 pl-3 text-right font-normal">Shares</th>
                <th className="w-[90px] pb-1.5 pl-3 text-right font-normal">Ownership</th>
              </tr>
            </thead>
            <tbody>
              {view.top.map((h, i) => (
                <OwnershipRow key={`${h.name}-${i}`} name={h.name} shares={h.shares} pct={h.pct} width={(100 * h.shares) / max} color={GROUPS[h.group].color} />
              ))}
              {view.rest && <OwnershipRow name="Other shareholders" muted shares={view.rest.shares} pct={view.rest.pct} width={(100 * view.rest.shares) / max} color="bg-neutral-30" />}
            </tbody>
          </table>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{DASH}</p>
      )}
    </Card>
  );
}

function OwnershipRow({ name, shares, pct, width, color, muted }: { name: string; shares: number; pct: number; width: number; color: string; muted?: boolean }) {
  const f = useFormat();
  return (
    <tr className="border-t border-line">
      <td className={`py-[7px] ${muted ? "text-muted-foreground" : ""}`}>{name}</td>
      <td className="hidden py-[7px] pl-3 sm:table-cell">
        <div className="h-2 w-full overflow-hidden rounded-[3px] bg-neutral-5">
          <div className={`h-full ${color} transition-[width] duration-200`} style={{ width: `${width}%` }} />
        </div>
      </td>
      <td className="py-[7px] pl-3 text-right tabular-nums">{f.number(shares)}</td>
      <td className="py-[7px] pl-3 text-right tabular-nums">{f.percent(pct)}</td>
    </tr>
  );
}

function FundingRoundsCard({ rounds }: { rounds: RoundRow[] }) {
  const f = useFormat();
  const th = "pb-1.5 pl-3 text-right font-normal align-bottom";
  return (
    <Card className="p-4">
      <h3 className="text-sm font-medium tracking-tight">Funding rounds</h3>
      <div className="overflow-x-auto">
        <table className="mt-3.5 w-full min-w-[480px] border-collapse text-[13px]">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="pb-1.5 font-normal">Round</th>
              <th className="pb-1.5 pl-3 font-normal">Date</th>
              <th className={th}>Price per share</th>
              <th className={th}>Raised</th>
              <th className={th}>Post-money valuation</th>
              <th className={th}>
                <Hint text="Price per share compared with the previous round" align="end">
                  Step-up
                </Hint>
              </th>
            </tr>
          </thead>
          <tbody>
            {rounds.map((r, i) => (
              <tr key={`${r.name}-${i}`} className="border-t border-line whitespace-nowrap">
                <td className="py-[7px]">{r.name}</td>
                <td className="py-[7px] pl-3 text-muted-foreground">{r.date ? formatYearMonth(r.date, f.locale, "short") : DASH}</td>
                <Num value={f.price(r.pricePerShare)} unknown={r.pricePerShare === null} />
                <Num value={f.money(r.raised)} unknown={r.raised === null} />
                <Num value={f.money(r.postMoney)} unknown={r.postMoney === null} />
                <Num value={r.stepUp === null ? DASH : `${r.stepUp.toFixed(1)}×`} unknown={r.stepUp === null} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Num({ value, unknown }: { value: string; unknown: boolean }) {
  return <td className={`py-[7px] pl-3 text-right tabular-nums ${unknown ? "text-muted-foreground" : ""}`}>{value}</td>;
}

function VestingCard({ vesting }: { vesting: VestingView }) {
  const f = useFormat();
  const { resolvedTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const colors = getChartColors(resolvedTheme === "dark");
  const data = vesting.points.map((p) => ({ ...p, t: Date.parse(`${p.date}T00:00:00Z`) }));
  const first = data[0]?.t ?? 0;
  const last = data.at(-1)?.t ?? 0;
  const todayT = Date.parse(`${vesting.today}T00:00:00Z`);
  const years: number[] = [];
  for (let y = new Date(first).getUTCFullYear(); Date.UTC(y, 0, 1) <= last; y++) if (Date.UTC(y, 0, 1) >= first) years.push(Date.UTC(y, 0, 1));
  const compact = (n: number) => new Intl.NumberFormat(f.locale, { notation: "compact", maximumFractionDigits: 1 }).format(n);
  const showToday = todayT >= first && todayT <= last;
  // Near the right edge the label goes left of the line, or the plot area would clip it.
  const todayNearEnd = last > first && (todayT - first) / (last - first) > 0.85;
  const missing = vesting.grantsWithoutTerms;

  return (
    <Card className="p-4">
      <div className="mb-2 flex items-center gap-1.5">
        <h3 className="text-sm font-medium tracking-tight">Vesting</h3>
        {missing > 0 && (
          <Hint text={`${f.number(missing)} ${missing === 1 ? "grant has" : "grants have"} no vesting terms recorded and ${missing === 1 ? "is" : "are"} left out of Vested.`}>
            <TriangleAlert className="size-3.5 text-status-warning-dark" aria-label="Vesting terms missing" />
          </Hint>
        )}
      </div>
      <div className="mb-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <i className="inline-block size-2.5 rounded-[2px] bg-neutral-70" />
          Granted {f.number(vesting.granted)}
        </span>
        <span className="flex items-center gap-1.5">
          <i className="inline-block size-2.5 rounded-[2px] bg-chart-1" />
          Vested {f.number(vesting.vested)}
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="18" height="4" aria-hidden>
            <line x1="0" x2="18" y1="2" y2="2" className="stroke-chart-1" strokeWidth="2" strokeDasharray="4 4" />
          </svg>
          Scheduled
        </span>
      </div>
      <div className="h-56">
        {mounted ? (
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
              <YAxis
                tickFormatter={compact}
                tick={{ fontSize: chartConfig.style.fontSize, fill: colors.text }}
                tickLine={chartConfig.axis.tickLine}
                axisLine={chartConfig.axis.axisLine}
                width={40}
                allowDecimals={false}
              />
              <Tooltip
                cursor={{ stroke: colors.muted, strokeDasharray: chartConfig.tooltip.cursor.strokeDasharray }}
                content={({ active, payload }) => {
                  const p = active && payload?.[0] ? (payload[0].payload as (typeof data)[number]) : null;
                  if (!p) return null;
                  return (
                    <div className="rounded-lg bg-popover p-2.5 text-xs shadow-lg ring-1 ring-surface-ring">
                      <p className="mb-1 font-medium text-popover-foreground">{formatDateOnly(p.date, f.locale)}</p>
                      <p className="text-muted-foreground">Granted <span className="text-popover-foreground tabular-nums">{f.number(p.granted)}</span></p>
                      <p className="text-muted-foreground">
                        {p.vested !== null ? "Vested" : "Scheduled"} <span className="text-popover-foreground tabular-nums">{f.number(p.vested ?? p.scheduled ?? 0)}</span>
                      </p>
                    </div>
                  );
                }}
              />
              <Area type="linear" dataKey="vested" stroke={colors.primary} strokeWidth={2} fill={colors.primary} fillOpacity={0.14} isAnimationActive={false} connectNulls={false} dot={false} activeDot={false} />
              <Line type="linear" dataKey="scheduled" stroke={colors.primary} strokeWidth={2} strokeDasharray="4 4" dot={false} activeDot={false} isAnimationActive={false} connectNulls={false} />
              <Line type="stepAfter" dataKey="granted" stroke={colors.strong} strokeWidth={2} dot={false} activeDot={false} isAnimationActive={false} />
              {showToday && (
                <ReferenceLine x={todayT} stroke={colors.muted} strokeWidth={1} label={{ value: "Today", position: todayNearEnd ? "insideTopRight" : "insideTopLeft", fill: colors.text, fontSize: 11 }} />
              )}
              {showToday && <ReferenceDot x={todayT} y={vesting.vested} r={4} fill={colors.primary} stroke={colors.background} strokeWidth={2} />}
            </ComposedChart>
          </ResponsiveContainer>
        ) : null}
      </div>
      {vesting.holders.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[480px] border-collapse text-[13px]">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="pb-1.5 font-normal">Holder</th>
                <th className="pb-1.5 pl-3 text-right font-normal">Granted</th>
                <th className="pb-1.5 pl-3 text-right font-normal">Vested</th>
                <th className="w-[28%] pb-1.5 pl-3 font-normal">Share vested</th>
                <th className="pb-1.5 pl-3 text-right font-normal">Vesting ends</th>
              </tr>
            </thead>
            <tbody>
              {vesting.holders.map((h) => {
                const share = h.granted > 0 ? h.vested / h.granted : 0;
                return (
                  <tr key={h.name} className="border-t border-line whitespace-nowrap">
                    <td className="py-[7px] pr-3">{h.name}</td>
                    <Num value={f.number(h.granted)} unknown={false} />
                    <Num value={h.end ? f.number(h.vested) : DASH} unknown={!h.end} />
                    <td className="py-[7px] pl-3">
                      {h.end && (
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                            <div className="h-full rounded-full bg-chart-1" style={{ width: `${Math.round(share * 100)}%` }} />
                          </div>
                          <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">{Math.round(share * 100)}%</span>
                        </div>
                      )}
                    </td>
                    <Num value={h.end ? formatDateOnly(h.end, f.locale) : DASH} unknown={!h.end} />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
