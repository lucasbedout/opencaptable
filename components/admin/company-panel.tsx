"use client";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useBrand } from "@/components/company-brand";
import { esopPercentage, formatRoundDate, type CompanyFactKey, type CompanyFacts } from "@/lib/company-facts";
import { actorLabel } from "@/lib/activity";
import { AgentsCard } from "@/components/admin/agents-card";
import { LlmKeyCard } from "@/components/admin/llm-key-card";

export function CompanyPanel({ facts, isOwner = false }: { facts: CompanyFacts; isOwner?: boolean }) {
  const brand = useBrand();
  const { locale, currency, appUrl } = brand;
  const money = (n: number) => new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 2 }).format(n);
  const num = (n: number) => new Intl.NumberFormat(locale).format(n);

  const rows: { key: CompanyFactKey; label: string; value: string }[] = [
    { key: "share_price", label: "Price per share (last round)", value: money(facts.sharePrice) },
    { key: "fmv_per_share", label: "Fair market value per share", value: money(facts.fmvPerShare) },
    { key: "valuation", label: "Valuation", value: money(facts.valuation) },
    { key: "fully_diluted_shares", label: "Fully diluted shares", value: num(facts.fullyDilutedShares) },
    { key: "esop_pool_shares", label: "Employee pool", value: `${num(facts.esopPoolShares)} (${facts.fullyDilutedShares > 0 ? `${esopPercentage(facts).toFixed(1)}%` : "-"})` },
    {
      key: "default_vesting",
      label: "Default vesting",
      value: `${facts.defaultVesting.totalMonths} months, ${facts.defaultVesting.cliffMonths}-month cliff, ${facts.defaultVesting.yearlyPercentages.join(" / ")}%`,
    },
    {
      key: "strike_tiers",
      label: "Strike tiers",
      value: facts.strikeTiers.map((t) => `${t.roundName} ${money(t.strikePrice)}${t.beforeDate ? ` before ${t.beforeDate}` : ""}`).join(" · "),
    },
    {
      key: "funding_rounds",
      label: "Funding rounds",
      value: facts.fundingRounds.map((r) => `${r.name} (${formatRoundDate(r.date, "short")})`).join(" · ") || "None recorded",
    },
  ];

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Company facts in effect today</CardTitle>
          <CardDescription>
            Read from the database. Agents change them with set_company_fact and a source document; in approval mode the change
            waits in Drafted changes until you apply it.
            {facts.source === "code-fallback" && " Some facts are not recorded yet and show neutral defaults."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <table className="w-full text-sm">
            <tbody>
              {rows.map((r) => {
                const p = facts.provenance[r.key];
                return (
                  <tr key={r.key} className="border-t border-border/50 align-top first:border-0">
                    <td className="py-2 pr-4 text-muted-foreground whitespace-nowrap">{r.label}</td>
                    <td className="py-2 pr-4 font-medium">{r.value}</td>
                    <td className="py-2 text-xs text-muted-foreground">
                      {p ? (
                        <>
                          since {p.effectiveDate} · {actorLabel(p.createdBy)}
                          {p.sourceDocument ? ` · ${p.sourceDocument}` : " · no source document"}
                        </>
                      ) : (
                        "not recorded"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <AgentsCard appUrl={appUrl} isOwner={isOwner} />
      <LlmKeyCard />
    </div>
  );
}
