"use client";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useBrand } from "@/components/company-brand";
import { esopPercentage, formatRoundDate, type CompanyFactKey, type CompanyFacts } from "@/lib/company-facts";
import { actorLabel } from "@/lib/activity";
import { AgentsCard } from "@/components/admin/agents-card";
import { LlmKeyCard } from "@/components/admin/llm-key-card";
import { formatDateOnly } from "@/lib/date-only";
import type { PoolUsage } from "@/lib/company-facts-pool";
import { missingFactsNotice } from "@/lib/missing-facts";
import { describeVestingTerms } from "@/lib/vesting-templates";
import { DefaultVestingCard } from "@/components/admin/default-vesting-card";

export function CompanyPanel({
  facts,
  isOwner = false,
  pool = null,
}: {
  facts: CompanyFacts;
  isOwner?: boolean;
  /** Pool usage computed from the grants (GET /api/admin/allocations). Null while loading. */
  pool?: PoolUsage | null;
}) {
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
      value: facts.defaultVesting ? describeVestingTerms(facts.defaultVesting) : "Not recorded",
    },
    {
      key: "strike_tiers",
      label: "Strike tiers",
      value: facts.strikeTiers.map((t) => `${t.roundName} ${money(t.strikePrice)}${t.beforeDate ? ` before ${t.beforeDate}` : ""}`).join(" · "),
    },
    {
      key: "funding_rounds",
      label: "Funding rounds",
      value: facts.fundingRounds.map((r) => `${r.name} (${formatRoundDate(r.date, "short", locale)})`).join(" · ") || "None recorded",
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
          </CardDescription>
          {missingFactsNotice(facts) && (
            <p className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-sm text-amber-700 dark:text-amber-300">
              {missingFactsNotice(facts)}
            </p>
          )}
        </CardHeader>
        <CardContent>
          <table className="w-full text-sm">
            <tbody>
              {rows.map((r) => {
                const p = facts.provenance[r.key];
                return (
                  <tr key={r.key} className="border-t border-border/50 align-top first:border-0">
                    <td className="py-2 pr-4 text-muted-foreground whitespace-nowrap">{r.label}</td>
                    <td className="py-2 pr-4 font-medium">{p ? r.value : <span className="text-muted-foreground">Not recorded</span>}</td>
                    <td className="py-2 text-xs text-muted-foreground">
                      {p ? (
                        <>
                          since {formatDateOnly(p.effectiveDate, locale)} · {actorLabel(p.createdBy)}
                          {p.sourceDocument ? ` · ${p.sourceDocument}` : " · no source document"}
                        </>
                      ) : (
                        ""
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Pool usage, computed from the grants</CardTitle>
          <CardDescription>
            Every active grant draws on the pool. Lapsed shares and the unvested shares of people who left go back to it.
            Exercised shares stay used. Updated as soon as a grant changes.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!pool ? (
            <p className="text-sm text-muted-foreground">Loading...</p>
          ) : (
            <div className="space-y-4">
              {pool.poolSize > 0 && (
                <div>
                  <div className="flex justify-between text-xs text-muted-foreground mb-1">
                    <span>
                      {num(pool.used)} used of {num(pool.poolSize)}
                      {pool.usedPct !== null ? ` (${pool.usedPct.toFixed(1)}%)` : ""}
                    </span>
                    <span>{pool.available >= 0 ? `${num(pool.available)} available` : `${num(-pool.available)} over the pool`}</span>
                  </div>
                  <div className="h-2 rounded-full bg-muted overflow-hidden" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, pool.usedPct ?? 0)} aria-label="Pool used">
                    <div
                      className={`h-full ${pool.available < 0 ? "bg-destructive" : "bg-primary"}`}
                      style={{ width: `${Math.min(100, pool.usedPct ?? 0)}%` }}
                    />
                  </div>
                </div>
              )}
              <table className="w-full text-sm">
                <tbody>
                  {[
                    ["Pool size (entered)", pool.poolSize ? num(pool.poolSize) : "not recorded"],
                    ["Granted on active grants", `${num(pool.granted)} (${pool.activeGrants} grant${pool.activeGrants === 1 ? "" : "s"})`],
                    ["Lapsed, back in the pool", num(pool.lapsed)],
                    ["Forfeited by leavers, back in the pool", num(pool.forfeited)],
                    ["Used", num(pool.used)],
                    ["Available", pool.poolSize ? num(pool.available) : "-"],
                    ["Exercised (included in used)", num(pool.exercised)],
                    ["Fully diluted shares (entered)", pool.fullyDilutedEntered ? num(pool.fullyDilutedEntered) : "not recorded"],
                    ["Fully diluted shares (computed from grants)", pool.fullyDilutedEntered ? num(pool.fullyDilutedComputed) : "-"],
                  ].map(([label, value]) => (
                    <tr key={label} className="border-t border-border/50 first:border-0">
                      <td className="py-2 pr-4 text-muted-foreground whitespace-nowrap">{label}</td>
                      <td className="py-2 font-medium">{value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-muted-foreground">
                The entered fully diluted count comes from the share register and already includes the whole pool, granted or
                not. Grants inside the pool do not change it; grants beyond the pool do.
              </p>
              {pool.warnings.length > 0 && (
                <ul className="text-sm text-warning space-y-0.5">
                  {pool.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              {pool.fullyDilutedEntered > 0 && pool.fullyDilutedComputed !== pool.fullyDilutedEntered && (
                <p className="text-sm text-destructive">
                  Mismatch: the grants imply {num(pool.fullyDilutedComputed)} fully diluted shares, the register says{" "}
                  {num(pool.fullyDilutedEntered)}.
                </p>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <DefaultVestingCard current={facts.provenance.default_vesting ? facts.defaultVesting : null} />

      <AgentsCard appUrl={appUrl} isOwner={isOwner} />
      <LlmKeyCard />
    </div>
  );
}
