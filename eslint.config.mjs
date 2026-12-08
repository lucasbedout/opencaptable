import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Agent worktrees are other checkouts of this repo.
    ".claude/**",
  ]),
  {
    // The React Compiler (react-hooks v6) rules below flag pre-existing patterns
    // — client-side data fetching in effects and chart components defined during
    // render. They are real signals but belong to the Phase 3 component refactor
    // (move fetching to Server Components, hoist chart subcomponents). Keep them
    // visible as warnings rather than blocking CI on a large refactor.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/static-components": "warn",
      "react-hooks/immutability": "warn",
    },
  },
  {
    // Tenancy (ADR-0006): the raw service-role client bypasses RLS and sees every company.
    // Company data goes through tenantDb() (lib/tenant-db.ts). Only the files below may import
    // the raw client, each for a global lookup that is not company data.
    files: ["**/*.ts", "**/*.tsx"],
    ignores: [
      "lib/supabase/admin.ts",
      "lib/tenant-db.ts", // the company-scoped wrapper itself
      "lib/tenant.ts", // the caller's own memberships; a company row by an id already proven
      "lib/accounts.server.ts", // global logins and profiles (identity only)
      "lib/agent/auth.ts", // token hash lookup (unique), yields the token's company
      "lib/self-host.server.ts", // self-host: the single company row
      "lib/rate-limit.server.ts", // rate limit counters
      "lib/mfa-recovery.server.ts", // a login's own recovery codes, authenticators and sessions (identity only)
      "lib/companies.server.ts", // hosted signup: the new company row
      "app/api/health/route.ts", // uptime probe: a head count on companies, returns no data
      "lib/monitoring.server.ts", // app_errors (global error log, no company data)
      "lib/onboarding-events.server.ts", // onboarding_events (funnel: step names only, no company data)
      "lib/staging-cleanup.server.ts", // daily cleanup: lists company ids, then works through tenantDb per company
      "lib/encrypt-existing.server.ts", // encryption backfill: lists company ids, then works through tenantDb per company
      "lib/webhooks/due.server.ts", // webhook cron: ids of companies with due deliveries (then tenantDb per company)
      "lib/register/import/expiry.server.ts", // ids of companies with expired import staging
      "lib/**/*.test.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@/lib/supabase/admin",
              message: "Use tenantDb(companyId) from @/lib/tenant-db (or ctx.db). The raw service-role client sees every company.",
            },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;
