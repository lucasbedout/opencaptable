import "server-only";
import { appConfig } from "@/lib/app-config";
import type { Brand } from "@/components/company-brand";
import { isHostedMode, type CompanyContext } from "@/lib/tenant";
import { helpBaseUrl } from "@/lib/public-help";

/**
 * The locale every human-facing date and number uses (the brand locale). Same for every company of
 * a deployment today; lib/date-only.ts falls back to "en-US" when it is not a valid locale.
 */
export function brandLocale(): string {
  return appConfig().locale;
}

/**
 * Name and currency shown for the active company. Hosted: the company's own row. Self-host: the
 * env branding (NEXT_PUBLIC_COMPANY_NAME, ...) when set, so upgraded installs look the same.
 */
export function brandFor(ctx: Pick<CompanyContext, "company">): Brand {
  const cfg = appConfig();
  const envNamed = !isHostedMode() && !!process.env.NEXT_PUBLIC_COMPANY_NAME?.trim();
  return {
    companyName: envNamed ? cfg.companyName : ctx.company.name,
    companyShortName: envNamed ? cfg.companyShortName : ctx.company.short_name,
    currency: envNamed && process.env.NEXT_PUBLIC_CURRENCY ? cfg.currency : ctx.company.currency,
    locale: brandLocale(),
    logoPath: isHostedMode() ? "" : cfg.logoPath,
    appUrl: cfg.appUrl,
    helpUrl: helpBaseUrl(),
  };
}
