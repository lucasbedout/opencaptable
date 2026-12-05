"use client";

import { useEffect, useState } from "react";
import { Bot } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { appConfig } from "@/lib/app-config";
import { esopPercentage, formatRoundDate, type CompanyFactKey, type CompanyFacts } from "@/lib/company-facts";
import { actorLabel } from "@/lib/activity";

interface AgentRow {
  id: string;
  name: string;
  scopes: string[];
  mode: "approval" | "live";
  client_name: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

export function CompanyPanel({ facts }: { facts: CompanyFacts }) {
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const { locale, currency, appUrl } = appConfig();
  const money = (n: number) => new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 2 }).format(n);
  const num = (n: number) => new Intl.NumberFormat(locale).format(n);

  useEffect(() => {
    fetch("/api/admin/agents")
      .then((r) => (r.ok ? r.json() : { agents: [] }))
      .then((d) => setAgents(d.agents ?? []))
      .catch(() => {});
  }, []);

  const rows: { key: CompanyFactKey; label: string; value: string }[] = [
    { key: "share_price", label: "Price per share (last round)", value: money(facts.sharePrice) },
    { key: "fmv_per_share", label: "Fair market value per share", value: money(facts.fmvPerShare) },
    { key: "valuation", label: "Valuation", value: money(facts.valuation) },
    { key: "fully_diluted_shares", label: "Fully diluted shares", value: num(facts.fullyDilutedShares) },
    { key: "esop_pool_shares", label: "Employee pool", value: `${num(facts.esopPoolShares)} (${esopPercentage(facts).toFixed(1)}%)` },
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

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bot className="h-5 w-5" />
            Connected agents
          </CardTitle>
          <CardDescription>
            AI apps with a token for this dashboard. Approval mode: their changes wait for you in Drafted changes. Live mode:
            they apply at once. Server URL: <code className="text-xs">{appUrl}/api/mcp</code>. Manage tokens with{" "}
            <code className="text-xs">bin/agent-token.mjs</code>.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {agents.length === 0 ? (
            <p className="text-sm text-muted-foreground">No apps connected.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="pb-2 font-medium">Name</th>
                  <th className="pb-2 font-medium">Access</th>
                  <th className="pb-2 font-medium">Mode</th>
                  <th className="pb-2 font-medium">Last client</th>
                  <th className="pb-2 font-medium">Last used</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((a) => (
                  <tr key={a.id} className={`border-t border-border/50 ${a.revoked_at ? "opacity-50" : ""}`}>
                    <td className="py-2 font-medium">{a.name}{a.revoked_at ? " (revoked)" : ""}</td>
                    <td className="py-2">{a.scopes.join(" + ")}</td>
                    <td className="py-2">
                      <span className={`text-xs px-2 py-0.5 rounded-full ${a.mode === "live" ? "bg-warning/10 text-warning" : "bg-success/10 text-success"}`}>
                        {a.mode}
                      </span>
                    </td>
                    <td className="py-2 text-muted-foreground">{a.client_name ?? "-"}</td>
                    <td className="py-2 text-muted-foreground">{a.last_used_at ? new Date(a.last_used_at).toLocaleString() : "never"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
