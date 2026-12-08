import "server-only";
import { appConfig } from "@/lib/app-config";
import type { CompanyFacts } from "@/lib/company-facts";
import { formatRoundDate } from "@/lib/company-facts";
import { describeVestingTerms } from "@/lib/vesting-templates";
import { recordedDefaultVesting } from "@/lib/vesting";

// Context for the AI help chat (app/api/chat). Built at request time from the company facts in the
// database, so no figure lives in code. Every logged-in employee can read this through the chat:
// keep it to what the employee dashboard already shows (no investor stakes, no individual grants).

export function buildChatContext(facts: CompanyFacts, brand: { companyName: string; currency: string; locale: string } = appConfig()): string {
  const { companyName, currency, locale } = brand;
  const money = (n: number) => new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 2 }).format(n);
  const num = (n: number) => new Intl.NumberFormat(locale).format(n);
  const v = recordedDefaultVesting(facts);
  const tiers = facts.strikeTiers
    .map((t) => `- ${t.roundName}: ${money(t.strikePrice)}${t.beforeDate ? ` (grants before ${t.beforeDate})` : " (current)"}`)
    .join("\n");
  const rounds = facts.fundingRounds
    .map((r) => `- ${r.name}${r.date ? ` (${formatRoundDate(r.date)})` : ""}: ${money(r.sharePrice)} per share`)
    .join("\n");

  return `
# ${companyName} equity reference

## Company figures in effect today
- Price per share (last round): ${money(facts.sharePrice)}
- Fully diluted shares: ${num(facts.fullyDilutedShares)}
- Employee pool: ${num(facts.esopPoolShares)} shares

## Strike prices (by grant date)
${tiers || "- Not recorded yet"}

## Funding rounds
${rounds || "- Not recorded yet"}

## Default vesting schedule
${
  v
    ? `- ${describeVestingTerms(v)}\n`
    : "- Not recorded. Do not assume a schedule: the employee's dashboard says when a grant's vesting is not recorded.\n"
}- A grant can have its own schedule; the employee's dashboard shows theirs.

## Equity types
- BSPCE: French employee warrants. Taxed on the gain when the shares are sold; the rate depends on how long the holder has been with the company. Rules change with finance laws: always point to a tax professional.
- BSA: warrants for advisors, contractors or people abroad. Usually a subscription price is paid per warrant.
- SO: stock options.

## Important terms
- Strike (exercise) price: what the holder pays per share to exercise.
- Cliff: waiting period before anything vests.
- Dilution: the ownership percentage falls when new shares are issued.
- Exercise: paying the strike price to turn warrants or options into shares.
- Exercise window: the time allowed to exercise after leaving. Unexercised shares lapse.
- Pending exercise: shares the holder has committed to exercise while the signed form or the strike payment is not on file yet. The dashboard labels them Pending exercise, with the share count. They stay outstanding: vesting totals do not count them as exercised or as lapsed.

## Exit scenarios
- Acquisition: shares are bought, usually for cash or the buyer's stock.
- IPO: shares become tradable, usually after a lock-up period.
- Liquidation preferences: investors may get their money back before other shareholders.
`;
}
