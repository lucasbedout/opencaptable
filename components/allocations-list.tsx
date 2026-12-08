"use client";

import { describeVestingTerms } from "@/lib/vesting-templates";
import { motion } from "framer-motion";
import { Layers } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { AllocationCalculations, formatCurrency, formatNumber, formatPercentage, formatDateUTC } from "@/lib/calculations";
import { formatAmount } from "@/lib/pending-exercise";
import { useBrand } from "@/components/company-brand";

interface AllocationsListProps {
  allocations: AllocationCalculations[];
  onUpdate: () => void;
  useApi?: boolean;
}

export function AllocationsList({ allocations }: AllocationsListProps) {
  const { locale } = useBrand();
  // Sort allocations by grant date
  const sortedAllocations = [...allocations].sort(
    (a, b) => a.vestingStartDate.getTime() - b.vestingStartDate.getTime()
  );

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.35 }}
    >
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <div className="rounded-lg bg-extra-voip p-1.5">
                  <Layers className="h-3.5 w-3.5 text-white" />
                </div>
                Your Grants
              </CardTitle>
              <CardDescription>
                {allocations.length} grant{allocations.length !== 1 ? "s" : ""} - each with its own vesting schedule
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Allocations List */}
          <div className="space-y-3">
            {sortedAllocations.map((allocation, index) => {
              const isFirst = index === 0;
              const cliffMonths = Math.max(0, allocation.terms.cliffMonths - allocation.monthsVested);

              return (
                <motion.div
                  key={allocation.id}
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: index * 0.05 }}
                  className={`relative p-4 rounded-lg border ${
                    isFirst ? "border-primary/30 bg-primary/5" : "border-border/50"
                  }`}
                >
                  <div className="flex items-start gap-4">
                    {/* Grant number badge */}
                    <div className={`flex-shrink-0 h-8 w-8 rounded-full flex items-center justify-center text-sm font-medium ${
                      isFirst
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground"
                    }`}>
                      #{index + 1}
                    </div>

                    {/* Grant details */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-sm font-medium text-foreground">
                          {formatNumber(allocation.shares)} shares
                        </span>
                        <span className="text-xs px-1.5 py-0.5 rounded-md bg-neutral-10 text-neutral-80">
                          {allocation.equityType}
                        </span>
                        {allocation.status === "promised" && (
                          <span className="text-xs px-1.5 py-0.5 rounded-md bg-status-warning-light text-status-warning-dark border border-status-warning/20">
                            Guaranteed, pending signature
                          </span>
                        )}
                        {allocation.status === "signed" && isFirst && (
                          <span className="text-xs px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20">
                            Initial Grant
                          </span>
                        )}
                        {allocation.exercisedShares > 0 && (
                          <span className="text-xs px-1.5 py-0.5 rounded bg-success/10 text-success border border-success/20">
                            {formatNumber(allocation.exercisedShares)} exercised
                          </span>
                        )}
                        {allocation.lapsedShares > 0 && (
                          <span className="text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-border">
                            {formatNumber(allocation.lapsedShares)} lapsed
                          </span>
                        )}
                        {allocation.pendingExerciseShares > 0 && (
                          <span
                            className="text-xs px-1.5 py-0.5 rounded-md bg-status-warning-light text-status-warning-dark border border-status-warning/20"
                            title={allocation.pendingExerciseNote ?? undefined}
                          >
                            Pending exercise · {formatNumber(allocation.pendingExerciseShares)} shares · {formatAmount(allocation.pendingExerciseAmount)} to pay
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-muted-foreground mb-2">
                        Vesting from {formatDateUTC(allocation.vestingStartDate, "long", locale)} • Strike: €{allocation.strikePriceValue.toFixed(2)}
                        {allocation.terminationDate && <> • Vesting stopped {formatDateUTC(allocation.terminationDate, "long", locale)}</>}
                        {allocation.pendingExerciseDate && <> • Exercise expected {formatDateUTC(allocation.pendingExerciseDate, "long", locale)}</>}
                      </p>
                      {allocation.pendingExerciseShares > 0 && allocation.pendingExerciseNote && (
                        <p className="text-xs text-muted-foreground mb-2">{allocation.pendingExerciseNote}</p>
                      )}

                      {/* Vesting progress bar */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-muted-foreground">
                            {!allocation.scheduleRecorded
                              ? "Vesting not recorded"
                              : allocation.isCliffMet
                                ? "Vesting"
                                : `Cliff in ${cliffMonths}mo`}
                          </span>
                          <span className="font-medium text-foreground">
                            {allocation.scheduleRecorded ? formatPercentage(allocation.vestingPercentage, 1) : "-"}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/50">
                          <motion.div
                            className={`h-full ${isFirst ? "bg-primary" : "bg-muted-foreground"}`}
                            initial={{ width: 0 }}
                            animate={{ width: `${allocation.scheduleRecorded ? Math.min(allocation.vestingPercentage, 100) : 0}%` }}
                            transition={{ duration: 0.5, delay: 0.2 + index * 0.1 }}
                          />
                        </div>
                      </div>

                      {/* Stats row */}
                      <div className="grid grid-cols-3 gap-2 mt-3">
                        <div>
                          <p className="text-xs text-muted-foreground">Vested</p>
                          <p className="text-sm font-medium text-success">
                            {allocation.scheduleRecorded ? formatNumber(allocation.vestedShares) : "-"}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Unvested</p>
                          <p className="text-sm font-medium text-muted-foreground">
                            {allocation.scheduleRecorded ? formatNumber(allocation.unvestedShares) : "-"}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Net Value</p>
                          <p className="text-sm font-medium text-primary">
                            {formatCurrency(allocation.netValue)}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>

          {/* Info about vesting */}
          <div className="pt-2 border-t border-border/50">
            <p className="text-xs text-muted-foreground">
              Each grant vests independently from its own start date.{" "}
              {[...new Set(sortedAllocations.filter((a) => a.scheduleRecorded).map((a) => describeVestingTerms(a.terms)))].join("; ") || "No vesting schedule recorded yet"}.
            </p>
          </div>
        </CardContent>
      </Card>
    </motion.div>
  );
}
