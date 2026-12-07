"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import { Sparkles, AlertTriangle, TrendingDown } from "lucide-react";
import Image from "next/image";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Slider } from "@/components/ui/slider";
import { useCompanyFacts } from "@/components/company-facts-provider";
import { scenarioShares } from "@/lib/company-facts";
import { formatCurrency, formatNumber } from "@/lib/calculations";
import { useBrand } from "@/components/company-brand";
import { pickScenario } from "@/lib/dashboard";

interface FutureProjectorProps {
  totalShares: number;
  exerciseCost: number;
}

// Allo surfaces for the scenario ladder, by position. Scenario data (incl. its legacy `color`)
// comes from company_facts and is not used for styling.
const SCENARIO_SURFACES = [
  "bg-allo-primary",
  "bg-allo-voip",
  "bg-allo-teal",
  "bg-allo-orange",
  "bg-allo-brand-dark",
  "bg-allo-pink",
  "bg-allo-tertiary",
  "bg-allo-gold",
];
const surfaceFor = (index: number) => SCENARIO_SURFACES[index % SCENARIO_SURFACES.length];

export function FutureProjector({ totalShares, exerciseCost }: FutureProjectorProps) {
  const brand = useBrand();
  const [valuationIndex, setValuationIndex] = useState(0);
  const facts = useCompanyFacts();
  // A fresh company has no projection_scenarios (and no fully diluted count): nothing to project.
  const scenarios =
    facts.fullyDilutedShares > 0 ? (facts.projectionScenarios ?? []).map((s) => ({ ...s, ...scenarioShares(facts, s) })) : [];
  const picked = pickScenario(scenarios, valuationIndex);
  const [imageErrors, setImageErrors] = useState<Set<number>>(new Set());

  if (!picked) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <div className="rounded-lg bg-action p-1.5">
              <Sparkles className="h-3.5 w-3.5 text-primary-foreground" />
            </div>
            Future Projector
          </CardTitle>
          <CardDescription>
            No exit scenarios recorded for {brand.companyShortName} yet. They show up here once the team adds them.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }
  const currentScenario = picked;

  // Calculate value using the simulated share price (accounting for dilution)
  const projectedValue = totalShares * currentScenario.sharePrice;
  const projectedGain = projectedValue - exerciseCost;
  const dilutionPercent = currentScenario.dilutionFromCurrent * 100;

  const handleImageError = (index: number) => {
    setImageErrors(prev => new Set(prev).add(index));
  };

  const formatValuation = (val: number) => {
    if (val >= 1000) return `€${(val / 1000).toFixed(1)}B`;
    return `€${val}M`;
  };

  const formatSharePrice = (price: number) => {
    if (price >= 10000) return `€${(price / 1000).toFixed(1)}K`;
    return `€${price.toFixed(0)}`;
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.6 }}
    >
      <Card className="overflow-hidden">
                <CardHeader className="relative">
          <CardTitle className="flex items-center gap-2">
            <div className="rounded-lg bg-action p-1.5">
              <Sparkles className="h-3.5 w-3.5 text-primary-foreground" />
            </div>
            Future Projector ✨
          </CardTitle>
          <CardDescription>
            See your equity value at different company stages
          </CardDescription>
        </CardHeader>
        <CardContent className="relative space-y-4">
          {/* Simulation Disclaimer */}
          <div className="flex items-start gap-2.5 rounded-xl bg-status-warning-light p-2.5 border border-status-warning/20">
            <AlertTriangle className="h-4 w-4 text-status-warning-dark flex-shrink-0 mt-0.5" />
            <div className="text-xs">
              <p className="font-medium text-foreground">Simulation only</p>
              <p className="text-muted-foreground">
                Dilution-adjusted estimates. Real outcomes vary.
              </p>
            </div>
          </div>

          {/* Scenario Selector Grid */}
          <div className="grid grid-cols-4 md:grid-cols-8 gap-1.5">
            {scenarios.map((scenario, index) => {
              const showImage = scenario.companyLogo && !imageErrors.has(index);

              return (
                <button
                  key={scenario.label}
                  onClick={() => setValuationIndex(index)}
                  className={`rounded-lg p-2 text-center transition-all flex flex-col items-center ${
                    index === valuationIndex
                      ? `${surfaceFor(index)} text-white shadow-md ring-2 ring-focus/40 ring-offset-1 ring-offset-background`
                      : "bg-neutral-5 ring-1 ring-inset ring-neutral-alpha-5 hover:bg-neutral-10"
                  }`}
                >
                  {/* Logo or Emoji */}
                  <div className="w-8 h-8 flex items-center justify-center mb-0.5">
                    {showImage ? (
                      <div className="relative w-6 h-6 rounded-md overflow-hidden bg-white">
                        <Image
                          src={scenario.companyLogo!}
                          alt={scenario.company || scenario.label}
                          fill
                          className="object-contain p-0.5"
                          unoptimized
                          onError={() => handleImageError(index)}
                        />
                      </div>
                    ) : (
                      <span className="text-lg">{scenario.emoji}</span>
                    )}
                  </div>

                  <p className={`text-[10px] font-medium truncate w-full ${
                    index === valuationIndex
                      ? "text-white-80"
                      : "text-muted-foreground"
                  }`}>
                    {scenario.company || scenario.label}
                  </p>
                  <p className={`text-xs font-semibold ${
                    index === valuationIndex
                      ? "text-white"
                      : "text-foreground"
                  }`}>
                    {formatValuation(scenario.valuation)}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Slider */}
          <div className="space-y-1.5">
            <Slider
              value={[valuationIndex]}
              onValueChange={(value) => setValuationIndex(value[0])}
              min={0}
              max={scenarios.length - 1}
              step={1}
            />
            <div className="flex justify-between text-[10px] text-muted-foreground px-1">
              <span>Seed</span>
              <span>Series A/B</span>
              <span>Unicorn 🦄</span>
              <span>IPO 🚀</span>
            </div>
          </div>

          {/* Projected Value Display */}
          <motion.div
            key={valuationIndex}
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className={`rounded-2xl ${surfaceFor(Math.min(valuationIndex, scenarios.length - 1))} p-4 text-white relative overflow-hidden shadow-md`}
          >
            {/* Background emoji */}
            <div className="absolute right-3 top-3 text-5xl opacity-20">
              {currentScenario.emoji}
            </div>

            <div className="relative">
              {/* Header with company or stage name */}
              <div className="flex items-center justify-center gap-1.5 mb-3">
                <span className="text-xl">{currentScenario.emoji}</span>
                <span className="text-sm font-medium">
                  {currentScenario.company
                    ? `If ${brand.companyShortName} reached ${currentScenario.company} level`
                    : /today/i.test(currentScenario.label)
                      ? "Your equity today"
                      : `At ${currentScenario.label} stage`
                  }
                </span>
              </div>

              <div className="text-center">
                <p className="text-xs text-white-80">Your shares would be worth</p>
                <p className="mt-1 font-display text-4xl font-semibold tracking-tight tabular-nums">
                  {formatCurrency(projectedValue)}
                </p>
                <p className="mt-1 text-xs text-white-80">
                  {formatNumber(totalShares)} shares × {formatSharePrice(currentScenario.sharePrice)}/share
                </p>
                <p className="mt-0.5 text-[10px] text-white-60">
                  {currentScenario.companyNote}
                </p>
              </div>

              <div className="mt-4 grid grid-cols-3 gap-2">
                <div className="rounded-lg bg-white-10 p-2 text-center ring-1 ring-inset ring-white-10">
                  <p className="text-[10px] text-white-80">Net Gain</p>
                  <p className="text-sm font-semibold">
                    {formatCurrency(projectedGain)}
                  </p>
                </div>
                <div className="rounded-lg bg-white-10 p-2 text-center ring-1 ring-inset ring-white-10">
                  <p className="text-[10px] text-white-80">Return</p>
                  <p className="text-sm font-semibold">
                    {exerciseCost > 0 ? `${((projectedGain / exerciseCost) * 100).toFixed(0)}%` : "∞"}
                  </p>
                </div>
                <div className="rounded-lg bg-white-10 p-2 text-center ring-1 ring-inset ring-white-10">
                  <p className="text-[10px] text-white-80">Multiplier</p>
                  <p className="text-sm font-semibold">
                    {facts.sharePrice > 0 ? `${(currentScenario.sharePrice / facts.sharePrice).toFixed(1)}x` : "-"}
                  </p>
                </div>
              </div>
            </div>
          </motion.div>

          {/* Dilution Info */}
          {dilutionPercent > 0 && (
            <div className="flex items-start gap-2.5 rounded-xl bg-neutral-3 p-3 border border-line">
              <TrendingDown className="h-4 w-4 text-muted-foreground flex-shrink-0 mt-0.5" />
              <div className="text-xs">
                <p className="font-medium text-foreground">
                  ~{dilutionPercent.toFixed(0)}% dilution to reach this stage
                </p>
                <p className="mt-0.5 text-muted-foreground">
                  Your {formatNumber(totalShares)} shares stay the same, but each round issues new shares to investors.
                </p>
              </div>
            </div>
          )}

          {/* How we calculate */}
          <details className="text-xs">
            <summary className="cursor-pointer text-muted-foreground hover:text-foreground transition-colors">
              How is this calculated?
            </summary>
            <div className="mt-2 rounded-xl bg-neutral-3 p-3 space-y-2 text-muted-foreground border border-border">
              <p><strong className="text-foreground">Formula:</strong> Your Value = Your Shares × Share Price at Stage</p>
              <p><strong className="text-foreground">Share Price:</strong> Valuation ÷ Total Shares (after dilution)</p>

              <div className="pt-2 border-t border-border">
                <p className="font-medium text-foreground mb-1.5">Benchmarks used:</p>
                <ul className="space-y-0.5 text-[10px]">
                  <li>• <strong>Series A/B:</strong> Typical SaaS multiples</li>
                  <li>• <strong>Invoice2Go:</strong> €580M exit (Bill.com, 2021)</li>
                  <li>• <strong>Aircall:</strong> €930M unicorn (2021)</li>
                  <li>• <strong>Atlassian:</strong> €5.4B IPO (2015)</li>
                  <li>• <strong>Unicorn:</strong> €1B milestone</li>
                  <li>• <strong>Decacorn:</strong> €10B milestone</li>
                </ul>
              </div>
            </div>
          </details>
        </CardContent>
      </Card>
    </motion.div>
  );
}
