"use client";

import { motion } from "framer-motion";
import { Calendar, Tag, Clock, Target, CheckCircle, AlertCircle, Unlock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EquityCalculations, LegacyEquityData, formatCurrency, formatNumber, formatPercentage, formatDateUTC, calculateVestedPercentage } from "@/lib/calculations";
import { useCompanyFacts } from "@/components/company-facts-provider";
import { MILESTONES } from "@/lib/milestones";
import { formatAmount } from "@/lib/pending-exercise";
import { useBrand } from "@/components/company-brand";
import { bspceSeniorityNotice } from "@/lib/equity-display";
import { todayUTC } from "@/lib/calculations";

interface EquityBreakdownProps {
  data: LegacyEquityData;
  calculations: EquityCalculations;
}

// Get celebration milestones based on months employed and vesting
function getMilestones(monthsEmployed: number, vestingPercentage: number, isCliffMet: boolean, equityType: "BSPCE" | "BSA" | "SO") {
  const milestones: Array<{ emoji: string; message: string }> = [];

  // Cliff milestone
  if (isCliffMet && monthsEmployed <= 13) {
    milestones.push(MILESTONES.cliffPassed);
  }

  // Anniversary milestones (within the month)
  if (monthsEmployed >= 12 && monthsEmployed < 13) {
    milestones.push(MILESTONES.oneYear);
  } else if (monthsEmployed >= 24 && monthsEmployed < 25) {
    milestones.push(MILESTONES.twoYears);
  } else if (monthsEmployed >= 36 && monthsEmployed < 37) {
    milestones.push(MILESTONES.threeYears);
    if (equityType === "BSPCE") {
      milestones.push(MILESTONES.bspceThreshold);
    }
  } else if (monthsEmployed >= 48 && monthsEmployed < 49) {
    milestones.push(MILESTONES.fourYears);
  }

  // Vesting milestones
  if (vestingPercentage >= 50 && vestingPercentage < 52) {
    milestones.push(MILESTONES.halfVested);
  }

  return milestones;
}

const InfoRow = ({
  icon: Icon,
  label,
  value,
  valueColor,
  emoji,
}: {
  icon: React.ElementType;
  label: string;
  value: string;
  valueColor?: string;
  emoji?: string;
}) => (
  <div className="flex items-center justify-between py-2.5 border-b border-border/50 last:border-0">
    <div className="flex items-center gap-2.5">
      <div className="rounded-md bg-secondary p-1.5">
        <Icon className="h-3.5 w-3.5 text-muted-foreground" />
      </div>
      <span className="text-sm text-muted-foreground">{label}</span>
    </div>
    <span className={`text-sm font-medium ${valueColor || "text-foreground"}`}>
      {emoji && <span className="mr-1">{emoji}</span>}
      {value}
    </span>
  </div>
);

// Cliff Countdown Ring Component
const CliffCountdownRing = ({
  monthsRemaining,
  size = 64
}: {
  monthsRemaining: number;
  size?: number;
}) => {
  const progress = ((12 - monthsRemaining) / 12) * 100;
  const strokeWidth = 4;
  const radius = (size - strokeWidth) / 2;
  const circumference = radius * 2 * Math.PI;
  const offset = circumference - (progress / 100) * circumference;

  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg className="transform -rotate-90" width={size} height={size}>
        {/* Background circle */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke="currentColor"
          strokeWidth={strokeWidth}
          fill="none"
          className="text-muted/30"
        />
        {/* Progress circle */}
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke="currentColor"
          strokeWidth={strokeWidth}
          fill="none"
          strokeLinecap="round"
          className="text-warning"
          initial={{ strokeDashoffset: circumference }}
          animate={{ strokeDashoffset: offset }}
          transition={{ duration: 1, delay: 0.3 }}
          style={{
            strokeDasharray: circumference,
          }}
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        <span className="text-lg font-bold text-foreground">{monthsRemaining}</span>
      </div>
    </div>
  );
};

export function EquityBreakdown({ data, calculations }: EquityBreakdownProps) {
  const brand = useBrand();
  const vestingProgressPercent = calculations.vestingPercentage;
  const milestones = getMilestones(
    calculations.monthsEmployed,
    calculations.vestingPercentage,
    calculations.isCliffMet,
    data.equityType
  ).filter(
    // Vesting milestones ("Fully vested!", "50% vested!") only when a schedule is recorded.
    (m) => calculations.anyScheduleRecorded || (m !== MILESTONES.fourYears && m !== MILESTONES.halfVested)
  );

  const facts = useCompanyFacts();

  // Cliff countdown: based on the earliest grant with a recorded schedule, with its own terms.
  const recorded = calculations.allocations.filter((a) => a.scheduleRecorded);
  const firstGrant = [...(recorded.length ? recorded : calculations.allocations)].sort(
    (a, b) => a.vestingStartDate.getTime() - b.vestingStartDate.getTime()
  )[0];
  const monthsToCliff = Math.max(0, firstGrant.terms.cliffMonths - firstGrant.monthsVested);
  const cliffPct = calculateVestedPercentage(firstGrant.terms.cliffMonths, firstGrant.terms);
  const cliffShares = Math.floor(firstGrant.shares * (cliffPct / 100));
  const multiGrant = calculations.allocations.length > 1;
  const pendingExerciseShares = calculations.allocations.reduce((sum, a) => sum + a.pendingExerciseShares, 0);
  const pendingExerciseAmount = calculations.allocations.reduce((sum, a) => sum + a.pendingExerciseAmount, 0);
  // Year markers: the first recorded grant's own yearly split (never a code default).
  const cumulative = (firstGrant.scheduleRecorded ? firstGrant.terms.yearlyPercentages : [])
    .map((_, i, arr) => arr.slice(0, i + 1).reduce((a, b) => a + b, 0))
    .slice(0, -1);
  const vestingKnown = calculations.anyScheduleRecorded;
  const bspceNotice = bspceSeniorityNotice(calculations.allocations, todayUTC());

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.3 }}
    >
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <div className="rounded-md bg-primary p-1.5">
              <Target className="h-3.5 w-3.5 text-primary-foreground" />
            </div>
            Your Equity Details
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Celebration Banner */}
          {milestones.length > 0 && (
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="rounded-lg bg-warning/10 p-3 border border-warning/20"
            >
              <div className="flex items-center gap-2.5">
                <div className="text-2xl">{milestones.map(m => m.emoji).join(" ")}</div>
                <div>
                  <p className="text-sm font-medium text-foreground">
                    Congratulations!
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {milestones.map(m => m.message).join(" • ")}
                  </p>
                </div>
              </div>
            </motion.div>
          )}

          {/* Cliff Countdown - Only show if cliff not yet passed */}
          {!calculations.isCliffMet && firstGrant.scheduleRecorded && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="rounded-lg bg-gradient-to-br from-warning/10 via-warning/5 to-transparent p-4 border border-warning/20"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <CliffCountdownRing monthsRemaining={monthsToCliff} size={64} />
                  <div>
                    <p className="text-xs text-warning font-medium uppercase tracking-wide">
                      Cliff Countdown ⏳
                    </p>
                    <p className="text-2xl font-bold text-foreground">
                      {monthsToCliff} month{monthsToCliff !== 1 ? "s" : ""} to go
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {formatNumber(cliffShares)} shares unlock at month {firstGrant.terms.cliffMonths}
                    </p>
                  </div>
                </div>
                <div className="text-4xl">🎯</div>
              </div>
              <div className="mt-3 pt-3 border-t border-warning/20">
                <p className="text-xs text-muted-foreground">
                  Stay until {formatDateUTC(firstGrant.cliffDate, "long", brand.locale)} to unlock your first {formatPercentage(cliffPct, 0)} of this grant.
                </p>
              </div>
            </motion.div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            {/* Grant Details */}
            <div className="space-y-1">
              <h4 className="text-xs font-medium text-muted-foreground mb-2">
                Grant Information
              </h4>
              <InfoRow
                icon={Tag}
                label="Total Shares Granted"
                value={formatNumber(data.totalShares)}
              />
              <InfoRow
                icon={Calendar}
                label={multiGrant ? "First Vesting Start" : "Vesting Start"}
                value={formatDateUTC(data.joinDate, "long", brand.locale)}
              />
              <InfoRow
                icon={Tag}
                label="Equity Type"
                value={multiGrant ? `${[...new Set(calculations.allocations.map((a) => a.equityType))].join(" + ")} (${calculations.allocations.length} grants)` : data.equityType}
              />
              <InfoRow
                icon={Tag}
                label={multiGrant ? "Avg Strike Price" : "Strike Price"}
                value={`€${calculations.averageStrikePrice.toFixed(2)}`}
                valueColor="text-success"
              />
              {pendingExerciseShares > 0 && (
                <InfoRow
                  icon={Tag}
                  label="Pending exercise"
                  value={formatNumber(pendingExerciseShares)}
                  valueColor="text-status-warning-dark"
                />
              )}
              {pendingExerciseShares > 0 && (
                <InfoRow
                  icon={Tag}
                  label="To pay at exercise"
                  value={formatAmount(Math.round(pendingExerciseAmount * 100) / 100)}
                  valueColor="text-status-warning-dark"
                />
              )}
            </div>

            {/* Current Values */}
            <div className="space-y-1">
              <h4 className="text-xs font-medium text-muted-foreground mb-2">
                Current Valuation
              </h4>
              <InfoRow
                icon={Tag}
                label="Last Round Share Price"
                value={`€${facts.sharePrice.toFixed(2)}`}
              />
              <InfoRow
                icon={Tag}
                label="Exercise Cost"
                value={formatCurrency(calculations.exerciseCost)}
                valueColor="text-warning"
              />
              <InfoRow
                icon={Tag}
                label="Subscription Price"
                value={calculations.averageSubscriptionPrice > 0 ? `€${calculations.averageSubscriptionPrice.toFixed(2)}/share` : "None"}
              />
              <InfoRow
                icon={Tag}
                label="Net Value at Exit"
                value={formatCurrency(calculations.netValueAtExit)}
                valueColor="text-primary"
              />
            </div>
          </div>

          {/* Vesting Progress */}
          <div className="space-y-3 pt-4 border-t border-border/50">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-medium text-muted-foreground">
                Vesting Progress
              </h4>
              <span className="text-sm font-medium text-foreground">
                {vestingKnown ? (
                  <>
                    {formatPercentage(vestingProgressPercent, 1)}
                    {vestingProgressPercent >= 100 && " 🏆"}
                  </>
                ) : (
                  <span className="text-muted-foreground">Vesting not recorded</span>
                )}
              </span>
            </div>

            {vestingKnown && (
            <div className="relative h-2 w-full overflow-hidden rounded-full bg-secondary">
              <motion.div
                className="h-full bg-primary"
                initial={{ width: 0 }}
                animate={{ width: `${Math.min(vestingProgressPercent, 100)}%` }}
                transition={{ duration: 1, delay: 0.5 }}
              />
              {/* Milestone markers */}
              <div className="absolute inset-0 flex items-center">
                {cumulative.map((pct, i) => (
                  <div key={i} className="absolute w-px h-full bg-border" style={{ left: `${pct}%` }} title={`Year ${i + 1}: ${pct}%`} />
                ))}
              </div>
            </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="flex items-center gap-2">
                {!calculations.anyScheduleRecorded ? (
                  <>
                    <AlertCircle className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="text-xs text-muted-foreground">Vesting not recorded</span>
                  </>
                ) : calculations.isCliffMet ? (
                  <>
                    <CheckCircle className="h-3.5 w-3.5 text-success" />
                    <span className="text-xs text-muted-foreground">
                      Cliff passed 🎉
                    </span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="h-3.5 w-3.5 text-warning" />
                    <span className="text-xs text-muted-foreground">
                      Cliff in {monthsToCliff} months ⏳
                    </span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="text-xs text-muted-foreground">
                  {Math.floor(calculations.monthsEmployed / 12) >= 1
                    ? `${Math.floor(calculations.monthsEmployed / 12)}y ${calculations.monthsEmployed % 12}m at ${brand.companyShortName}`
                    : `${calculations.monthsEmployed}m at ${brand.companyShortName}`
                  }
                </span>
              </div>
            </div>

            {vestingKnown ? (
            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="rounded-lg bg-success/10 p-3 border border-success/20">
                <p className="text-xs text-success font-medium">
                  Vested Shares ✅
                </p>
                <p className="text-xl font-semibold text-foreground">
                  {formatNumber(calculations.vestedShares)}
                </p>
              </div>
              <div className="rounded-lg bg-muted/50 p-3 border border-border">
                <p className="text-xs text-muted-foreground font-medium">
                  Unvested Shares 🔒
                </p>
                <p className="text-xl font-semibold text-foreground">
                  {formatNumber(calculations.unvestedShares)}
                </p>
              </div>
            </div>
            ) : (
              <p className="pt-2 text-xs text-muted-foreground">
                Your vesting schedule is not on file yet, so no vested or unvested count is shown. Ask the{" "}
                {brand.companyShortName} team to record it.
              </p>
            )}

            {/* BSPCE 3-year mark: real grant dates, recorded vesting only, no rate figures (they change). */}
            {bspceNotice && (
              <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3 border border-border">
                <div className="flex items-center gap-2.5">
                  <span className="text-xl">💰</span>
                  <div>
                    <p className="text-xs text-foreground font-medium">BSPCE and the 3-year mark</p>
                    <p className="text-xs text-muted-foreground">
                      French tax on a BSPCE gain may be lower once you have 3 years at the company. Counting from your first
                      BSPCE grant ({formatDateUTC(bspceNotice.since, "long", brand.locale)}), that is{" "}
                      {formatDateUTC(bspceNotice.reachedOn, "long", brand.locale)} ({bspceNotice.monthsLeft} month
                      {bspceNotice.monthsLeft === 1 ? "" : "s"}). An earlier start at the company counts. Not tax advice.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </motion.div>
  );
}
