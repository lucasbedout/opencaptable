"use client";

import { motion } from "framer-motion";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from "recharts";
import { Clock, Info } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  calculateCombinedVestingScheduleData,
  formatDateUTC,
  formatNumber,
  formatPercentage,
  type Allocation,
} from "@/lib/calculations";
import { useCompanyFacts } from "@/components/company-facts-provider";
import { allocationVesting } from "@/lib/calculations";
import { describeVestingTerms } from "@/lib/vesting-templates";
import { getChartColors, chartConfig } from "@/lib/chart-config";
import { useBrand } from "@/components/company-brand";

interface VestingProgressProps {
  /** Every active grant; each vests from its own start date with its own terms. */
  allocations: Allocation[];
  /** Full months since the earliest vesting start ("You" marker). */
  monthsEmployed: number;
}

export function VestingProgress({ allocations, monthsEmployed }: VestingProgressProps) {
  const facts = useCompanyFacts();
  const { locale } = useBrand();
  // The year table shows the schedule of the earliest grant whose vesting is recorded (never a
  // code default). The chart sums every recorded grant on its own terms.
  const recorded = [...allocations]
    .sort((a, b) => a.vestingStartDate.getTime() - b.vestingStartDate.getTime())
    .map((a) => allocationVesting(a, facts))
    .filter((v) => v.recorded);
  const firstTerms = recorded[0]?.recorded ? recorded[0].terms : null;
  const schedules = new Set(recorded.map((v) => (v.recorded ? describeVestingTerms(v.terms) : "")));
  // Linear schedules get one equal row per year so the table still reads year by year.
  const VESTING_SCHEDULE = firstTerms
    ? {
        ...firstTerms,
        yearlyPercentages: firstTerms.yearlyPercentages.length
          ? firstTerms.yearlyPercentages
          : firstTerms.totalMonths >= 12 && firstTerms.totalMonths % 12 === 0
            ? Array.from({ length: firstTerms.totalMonths / 12 }, () => Math.round((100 / (firstTerms.totalMonths / 12)) * 100) / 100)
            : [],
      }
    : { cliffMonths: 0, totalMonths: 0, yearlyPercentages: [] as number[] };
  const { resolvedTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const colors = getChartColors(resolvedTheme === "dark");
  const scheduleData = calculateCombinedVestingScheduleData(allocations, facts);

  // A render function, not a component defined during render (it reads the app locale).
  const renderTooltip = ({ active, payload }: { active?: boolean; payload?: ReadonlyArray<{ payload: typeof scheduleData[0] }> }) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div className="rounded-lg bg-popover p-3 shadow-lg ring-1 ring-surface-ring">
          <p className="text-sm font-medium text-popover-foreground">
            Month {data.month} (Year {data.year})
          </p>
          <p className="text-xs text-muted-foreground">
            {formatDateUTC(data.date, "monthYear", locale)}
          </p>
          <div className="mt-2 space-y-1">
            <p className="text-xs">
              <span className="text-muted-foreground">Vested: </span>
              <span className="font-medium text-primary">
                {formatPercentage(data.vestedPercent, 1)}
              </span>
            </p>
            <p className="text-xs">
              <span className="text-muted-foreground">Shares: </span>
              <span className="font-medium text-popover-foreground">
                {formatNumber(data.vestedShares)}
              </span>
            </p>
          </div>
        </div>
      );
    }
    return null;
  };

  // Don't render chart until mounted to avoid hydration issues
  if (!mounted) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <div className="rounded-md bg-success p-1.5">
              <Clock className="h-3.5 w-3.5 text-success-foreground" />
            </div>
            Vesting Schedule
          </CardTitle>
          <CardDescription>
            Your schedule: how your shares unlock over time
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="h-56 flex items-center justify-center">
            <div className="animate-pulse text-muted-foreground text-sm">Loading chart...</div>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.5 }}
    >
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <div className="rounded-md bg-success p-1.5">
              <Clock className="h-3.5 w-3.5 text-success-foreground" />
            </div>
            Vesting Schedule
          </CardTitle>
          <CardDescription>
            Your schedule: how your shares unlock over time
          </CardDescription>
        </CardHeader>
        <CardContent>
          {/* Chart */}
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={scheduleData} margin={{ top: 16, right: 24, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="vestingGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={colors.primary} stopOpacity={0.25} />
                    <stop offset="95%" stopColor={colors.primary} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  strokeDasharray={chartConfig.grid.strokeDasharray}
                  stroke={colors.grid}
                  strokeOpacity={chartConfig.grid.strokeOpacity}
                  vertical={false}
                />
                <XAxis
                  dataKey="month"
                  tick={{ fontSize: chartConfig.style.fontSize, fill: colors.text }}
                  tickLine={chartConfig.axis.tickLine}
                  axisLine={chartConfig.axis.axisLine}
                  tickFormatter={(value) => value % 12 === 0 ? `Y${value / 12}` : ""}
                  dy={8}
                />
                <YAxis
                  tick={{ fontSize: chartConfig.style.fontSize, fill: colors.text }}
                  tickLine={chartConfig.axis.tickLine}
                  axisLine={chartConfig.axis.axisLine}
                  tickFormatter={(value) => `${value}%`}
                  width={40}
                  domain={[0, 100]}
                />
                <Tooltip content={(p) => renderTooltip(p as unknown as Parameters<typeof renderTooltip>[0])} />
                <ReferenceLine
                  x={monthsEmployed}
                  stroke={colors.primary}
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  label={{
                    value: "You",
                    position: "top",
                    fill: colors.primary,
                    fontSize: 11,
                    fontWeight: 500,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="vestedPercent"
                  stroke={colors.primary}
                  strokeWidth={2.5}
                  fill="url(#vestingGradient)"
                  name="Your schedule"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          {/* Vesting Table */}
          <div className="mt-6">
            <h4 className="text-xs font-medium text-muted-foreground mb-3">
              Year-by-Year Breakdown
            </h4>
            <div className="overflow-hidden rounded-lg border border-border">
              <table className="w-full">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-3 py-2 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      Year
                    </th>
                    <th className="px-3 py-2 text-center text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      Vesting %
                    </th>
                    <th className="px-3 py-2 text-center text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      Cumulative
                    </th>
                    <th className="px-3 py-2 text-right text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      How
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {VESTING_SCHEDULE.yearlyPercentages.map((percent, index) => {
                    const cumulative = VESTING_SCHEDULE.yearlyPercentages
                      .slice(0, index + 1)
                      .reduce((a, b) => a + b, 0);
                    const isCurrentYear = Math.floor(monthsEmployed / 12) === index;

                    return (
                      <tr
                        key={index}
                        className={isCurrentYear ? "bg-primary/5" : ""}
                      >
                        <td className="px-3 py-2 text-sm font-medium text-foreground">
                          Year {index + 1}
                          {isCurrentYear && (
                            <span className="ml-2 inline-flex items-center rounded-md bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary border border-primary/20">
                              Current
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-sm text-center text-muted-foreground">
                          {percent}%
                        </td>
                        <td className="px-3 py-2 text-sm text-center font-medium text-primary">
                          {cumulative}%
                        </td>
                        <td className="px-3 py-2 text-xs text-right text-muted-foreground">
                          {index === 0 && VESTING_SCHEDULE.cliffMonths >= 12
                            ? `Cliff (month ${VESTING_SCHEDULE.cliffMonths})`
                            : `Monthly (${(percent / 12).toFixed(2)}%/mo)`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Info Box */}
          <div className="mt-4 flex items-start gap-2.5 rounded-lg bg-primary/5 p-3 border border-primary/10">
            <Info className="h-4 w-4 text-primary flex-shrink-0 mt-0.5" />
            <div className="text-xs">
              <p className="font-medium text-foreground">{firstTerms ? describeVestingTerms(firstTerms) : "Vesting not recorded"}</p>
              <p className="mt-1 text-muted-foreground">
                {allocations.length > 1
                  ? `The chart adds up your grants whose vesting is recorded, each from its own start date. ${
                      schedules.size > 1 ? "Your grants have different schedules; the table shows the first one." : "The table shows their schedule."
                    }`
                  : "The schedule written in your grant."}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    </motion.div>
  );
}
