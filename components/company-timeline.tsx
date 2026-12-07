"use client";

import { motion } from "framer-motion";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceDot,
} from "recharts";
import { Rocket, TrendingUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useCompanyFacts } from "@/components/company-facts-provider";
import { formatCurrency } from "@/lib/calculations";
import { formatRoundDate } from "@/lib/company-facts";
import { getChartColors, chartConfig } from "@/lib/chart-config";
import { useBrand } from "@/components/company-brand";

interface CompanyTimelineProps {
  totalShares: number;
}

export function CompanyTimeline({ totalShares }: CompanyTimelineProps) {
  const facts = useCompanyFacts();
  const { locale } = useBrand();
  const FUNDING_ROUNDS = facts.fundingRounds;
  const { resolvedTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const colors = getChartColors(resolvedTheme === "dark");

  const chartData = FUNDING_ROUNDS.map((round) => ({
    name: round.name,
    date: formatRoundDate(round.date, "short", locale),
    sharePrice: round.sharePrice,
    valuation: round.valuation / 1_000_000,
    yourValue: totalShares * round.sharePrice,
  }));

  const priceGrowth =
    FUNDING_ROUNDS.length > 0
      ? (((facts.sharePrice - FUNDING_ROUNDS[0].sharePrice) / FUNDING_ROUNDS[0].sharePrice) * 100).toFixed(1)
      : "0";

  const CustomTooltip = ({ active, payload }: { active?: boolean; payload?: Array<{ payload: typeof chartData[0] }> }) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div className="rounded-lg bg-popover p-3 shadow-lg ring-1 ring-surface-ring">
          <p className="text-sm font-medium text-popover-foreground">{data.name}</p>
          <p className="text-xs text-muted-foreground">{data.date}</p>
          <div className="mt-2 space-y-1">
            <p className="text-xs">
              <span className="text-muted-foreground">Share Price: </span>
              <span className="font-medium text-popover-foreground">
                €{data.sharePrice.toFixed(2)}
              </span>
            </p>
            <p className="text-xs">
              <span className="text-muted-foreground">Valuation: </span>
              <span className="font-medium text-popover-foreground">
                €{data.valuation.toFixed(1)}M
              </span>
            </p>
            <p className="text-xs">
              <span className="text-muted-foreground">Your shares: </span>
              <span className="font-medium text-primary">
                {formatCurrency(data.yourValue)}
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
            <div className="rounded-md bg-warning p-1.5">
              <Rocket className="h-3.5 w-3.5 text-warning-foreground" />
            </div>
            Company Journey
          </CardTitle>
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
      transition={{ delay: 0.4 }}
    >
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2">
              <div className="rounded-md bg-warning p-1.5">
                <Rocket className="h-3.5 w-3.5 text-warning-foreground" />
              </div>
              Company Journey
            </CardTitle>
            <div className="flex items-center gap-1.5 rounded-md bg-success/10 px-2 py-1 border border-success/20">
              <TrendingUp className="h-3.5 w-3.5 text-success" />
              <span className="text-xs font-medium text-success">
                +{priceGrowth}%
              </span>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {/* Chart */}
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 16, right: 24, left: 0, bottom: 0 }}>
                <CartesianGrid
                  strokeDasharray={chartConfig.grid.strokeDasharray}
                  stroke={colors.grid}
                  strokeOpacity={chartConfig.grid.strokeOpacity}
                  vertical={false}
                />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: chartConfig.style.fontSize, fill: colors.text }}
                  tickLine={chartConfig.axis.tickLine}
                  axisLine={chartConfig.axis.axisLine}
                  dy={8}
                />
                <YAxis
                  tick={{ fontSize: chartConfig.style.fontSize, fill: colors.text }}
                  tickLine={chartConfig.axis.tickLine}
                  axisLine={chartConfig.axis.axisLine}
                  tickFormatter={(value) => `€${value}`}
                  width={50}
                />
                <Tooltip content={<CustomTooltip />} />
                <defs>
                  <linearGradient id="lineGradient" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor={colors.primary} />
                    <stop offset="100%" stopColor={colors.secondary} />
                  </linearGradient>
                </defs>
                <Line
                  type="monotone"
                  dataKey="sharePrice"
                  stroke="url(#lineGradient)"
                  strokeWidth={2.5}
                  dot={false}
                />
                {chartData.map((entry) => (
                  <ReferenceDot
                    key={entry.name}
                    x={entry.date}
                    y={entry.sharePrice}
                    r={5}
                    fill={colors.primary}
                    stroke={colors.background}
                    strokeWidth={2}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>

          {/* Timeline Events */}
          <div className="mt-6 space-y-3">
            {FUNDING_ROUNDS.map((round, index) => (
              <motion.div
                key={round.name}
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.5 + index * 0.1 }}
                className="relative flex gap-3 pl-5"
              >
                <div className="absolute left-0 top-0 flex h-full w-5 items-center justify-center">
                  <div className="h-full w-px bg-border" />
                </div>
                <div className="absolute left-0 top-1 h-2.5 w-2.5 rounded-full border-2 border-primary bg-background" />
                <div className="flex-1 pb-4">
                  <div className="flex items-start justify-between">
                    <div>
                      <h4 className="text-sm font-medium text-foreground">
                        {round.name}
                      </h4>
                      <p className="text-xs text-muted-foreground">
                        {formatRoundDate(round.date, "long", locale)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-medium text-foreground">
                        €{round.sharePrice.toFixed(2)}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        €{(round.valuation / 1_000_000).toFixed(1)}M valuation
                      </p>
                    </div>
                  </div>
                  <div className="mt-2 rounded-md bg-primary/10 px-2.5 py-1.5 border border-primary/20">
                    <p className="text-xs text-primary">
                      Your shares would be worth{" "}
                      <span className="font-medium">
                        {formatCurrency(totalShares * round.sharePrice)}
                      </span>
                    </p>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        </CardContent>
      </Card>
    </motion.div>
  );
}
