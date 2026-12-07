"use client";

import { motion } from "framer-motion";
import { TrendingUp, Percent, Wallet, Award } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EquityCalculations } from "@/lib/calculations";
import { formatCurrency, formatNumber, formatPercentage } from "@/lib/calculations";
import { useCompanyFacts } from "@/components/company-facts-provider";
import { useBrand } from "@/components/company-brand";

interface HeroSummaryProps {
  calculations: EquityCalculations;
  totalShares: number;
}

const StatCard = ({
  label,
  value,
  subValue,
  icon: Icon,
  delay,
  gradient,
}: {
  label: string;
  value: string;
  subValue?: string;
  icon: React.ElementType;
  delay: number;
  gradient?: boolean;
}) => (
  <motion.div
    initial={{ opacity: 0, y: 20 }}
    animate={{ opacity: 1, y: 0 }}
    transition={{ delay, duration: 0.5 }}
  >
    <Card
      className={`relative overflow-hidden p-4 ${
        gradient
          ? "bg-allo-brand-dark text-white border-0 shadow-md"
          : ""
      }`}
    >
      <div className="flex items-start justify-between">
        <div>
          <p
            className={`text-xs font-medium ${
              gradient ? "text-white-80" : "text-muted-foreground"
            }`}
          >
            {label}
          </p>
          <p
            className={`mt-1.5 font-display text-2xl font-semibold tracking-tight tabular-nums ${
              gradient ? "text-white" : "text-foreground"
            }`}
          >
            {value}
          </p>
          {subValue && (
            <p
              className={`mt-0.5 text-xs ${
                gradient ? "text-white-60" : "text-muted-foreground"
              }`}
            >
              {subValue}
            </p>
          )}
        </div>
        <div
          className={`rounded-lg p-2 ${
            gradient
              ? "bg-white-10 ring-1 ring-inset ring-white-10"
              : "bg-neutral-5"
          }`}
        >
          <Icon
            className={`h-4 w-4 ${
              gradient ? "text-white" : "text-muted-foreground"
            }`}
          />
        </div>
      </div>
      {gradient && (
        <div className="absolute -right-4 -bottom-4 h-24 w-24 rounded-full bg-white-5" />
      )}
    </Card>
  </motion.div>
);

export function HeroSummary({ calculations, totalShares }: HeroSummaryProps) {
  const brand = useBrand();
  const facts = useCompanyFacts();
  const gainPercentage = calculations.exerciseCost > 0
    ? ((calculations.totalGain / calculations.exerciseCost) * 100)
    : 0;

  return (
    <section>
      <motion.div
        initial={{ opacity: 0, y: -20 }}
        animate={{ opacity: 1, y: 0 }}
        className="mb-6"
      >
        <h1 className="font-display text-2xl font-semibold text-foreground">
          Your Equity at {brand.companyShortName}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Track your ownership in {brand.companyName}
        </p>
      </motion.div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Current Value"
          value={formatCurrency(calculations.currentValue)}
          subValue={`${formatNumber(totalShares)} shares @ ${formatCurrency(facts.sharePrice)}`}
          icon={Wallet}
          delay={0.1}
          gradient
        />
        <StatCard
          label="Total Gain"
          value={formatCurrency(calculations.totalGain)}
          subValue={`+${formatPercentage(gainPercentage, 0)} return`}
          icon={TrendingUp}
          delay={0.2}
        />
        <StatCard
          label="Ownership"
          value={formatPercentage(calculations.percentageOwnership, 4)}
          subValue="of company"
          icon={Percent}
          delay={0.3}
        />
        <StatCard
          label="Vested"
          value={`${formatNumber(calculations.vestedShares)}`}
          subValue={`${formatPercentage(calculations.vestingPercentage, 0)} of ${formatNumber(totalShares)} shares`}
          icon={Award}
          delay={0.4}
        />
      </div>
    </section>
  );
}
