# Architecture

How Open Cap Table fits together, and, most importantly, **where the source of
truth is** for each kind of data. Read this before changing data flow.

## Stack

Next.js 16 (App Router, React 19, Turbopack) on Vercel · Supabase (Postgres + Auth) · Tailwind 4
· TypeScript strict · pnpm.

## Request flow

```
Browser
  │
  ▼
middleware.ts → lib/supabase/middleware.ts   session refresh + CSRF origin allow-list
  │
  ├─ Server Components (app/**/page.tsx)      pageContext(): session + active company (lib/viewer.server.ts)
  │
  ├─ Client Components ("use client")         fetch() the API routes below
  │
  ▼
API routes (app/api/**)
  ├─ requireCompany() / requireAdmin()  who is calling, for which company (lib/tenant.ts)
  ├─ createClient()       RLS-scoped to the logged-in user   → holder reads
  └─ ctx.db = tenantDb(companyId)  service role PINNED to one company (lib/tenant-db.ts)
        │
        ▼
Supabase Postgres  ── every tenant table has company_id; RLS by membership
```

Auth is Supabase magic-link (and Google in hosted mode). `/api/auth/callback` verifies the link
(token hash or PKCE code) and ensures the global `profiles` row. What the person may then see
depends only on `company_members`. Self-host: the env rules (`NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS`,
`ADMIN_EMAILS`) decide who joins the single company (`lib/self-host.server.ts`). Hosted
(`HOSTED_MODE=true`): anyone can sign up and create a company; everything else is by invite.

## Tenancy (ADR-0006)

One database can hold many companies. Read [ADR-0006](adr/0006-multi-company-tenancy.md) before
adding a table or a route.

| Rule | Where |
|---|---|
| Every row of company data has `company_id`; composite foreign keys forbid cross-company links | `supabase/migrations/20261206000000_multi_company.sql` |
| User sessions only read, scoped by `is_member(company)` / `is_company_admin(company)` (aal2 when the company requires MFA) | same migration, RLS policies |
| Server code reaches company data only through `tenantDb(companyId)` | `lib/tenant-db.ts`; ESLint blocks the raw client elsewhere |
| The active company comes from the session cookie, re-checked against memberships each request | `lib/tenant.ts` (`getCompanyContext`, `requireCompany`) |
| An agent's company comes from its token only; tools run in `runInTenant` and reject unknown arguments | `lib/agent/auth.ts`, `lib/agent/tools.ts` |
| Cap-table values and files are encrypted in the app; the database and Storage hold ciphertext | `lib/field-codec.server.ts` (applied by `tenantDb`), [encryption.md](encryption.md) |
| Proof | `tests/isolation/` (`pnpm test:isolation`, local stack only) |

## Source of truth: read this table before adding a data source

| Data | Source of truth | Notes |
|---|---|---|
| An employee's grants (shares, type, strike, dates, exercise, lapse, pending exercise) | **Supabase `allocations`** | Read via `/api/allocations` (RLS: own rows). Writes are admin-only. Pending exercise is a commitment, not an exercise or a lapse ([ADR-0005](adr/0005-pending-exercise.md)). |
| Shareholder register: accounts, security classes, pools ([ADR-0007](adr/0007-shareholder-register.md)) | **Supabase `shareholder_accounts`, `security_classes`, `share_pools`, `pool_authorizations`** | Admin API `/api/admin/register/setup`. Accounts need no login; a holder reads only the account linked to them. Never deleted. |
| Shareholder register movements: numbered operations and their lines | **Supabase `register_operations`, `register_lines`** (written only by the register writers, after `validatePosting` in `lib/register/validate.ts`; values encrypted) | Admin API `/api/admin/register/operations`, `/api/admin/register/cap-table`; holder API `/api/register/me`. Holdings and totals are derived by `capTable()` in `lib/register/ledger.ts`, never stored. `company_facts.fully_diluted_shares` stays what admins or agents set. |
| Register reports, evidence, valuations | **Supabase `register_evidence`, `register_valuations`**; reports are generated on request, never stored | Admin API `/api/admin/register/reports` (cap table, statement, registre des mouvements; `.xlsx`/`.pdf`), `/api/admin/register/evidence` (link, remove, valuation, verify); holder API `/api/register/me/statement`. `lib/register/reports.ts` builds the tables, `export.server.ts` renders them. |
| Signed document of a register grant | **Supabase `register_evidence`**, entity `grant` (the grant's `register_lines` row), role `signed_original` | Admin API `/api/admin/register/holders` (`grant`, `sign`). The link is what lets the grant's holder open the file (`can_read_document`). No link: pending signature; the grant still counts. Shown by `holderEquity()` in `lib/register/holder-equity.ts`. |
| Register recovery and expiry | Database dump + bucket backup with per-object SHA-256 (`bin/storage-backup.mjs`); daily staging expiry cron | `bin/restore-drill.sh` (local drill), `/api/cron/register-import-purge` (`CRON_SECRET`, `vercel.json`). See docs/recovery.md. |
| Register import: staged batches, payloads, records | **Supabase `register_import_*`** + private bucket `register-import-staging` (encrypted, expiring) | Agent tools `check_register_import` / `import_register` (`lib/agent/register-tools.ts`); `lib/register/import/*`; published by `register_import_publish()` in one transaction. See docs/register-import.md. |
| Companies | **Supabase `companies`** | Name, currency, plan, `require_mfa`. Hosted: created at signup. Self-host: one row. |
| Members / roles | **Supabase `company_members`** | `role ∈ {owner, admin, holder}` per company, plus the name and email that company records. `profiles` is global identity only. |
| Company config: valuation, share price, vesting schedule, strike tiers, rounds | **Supabase `company_facts`** | Written by agents (ADR-0003/0004). Missing keys fall back to neutral zeros (`lib/default-facts.ts`). |
| Signed documents | **Storage bucket `equity-documents`** + `documents` / `document_links` | Private. Linked to grants, holders or facts (ADR-0004). |
| Agent proposals and import drafts | **Supabase `pending_changes`** | Approval inbox, per company. Imports share a `batch_id`. Nothing applies until an admin does. |
| Outbound webhooks | **Supabase `webhook_endpoints`** (secret AES-256-GCM, service role only) + **`webhook_deliveries`** (outbox) | Events queued by triggers in the same transaction as the write, sent after the response and by `/api/cron/webhooks`. [webhooks.md](webhooks.md) |
| A company's own LLM key | **Supabase `company_secrets`** | AES-256-GCM, bound to the company, service role only, never returned. |
| Free AI usage | **Supabase `company_usage`** | Documents and pages per company per month. |
| Deployment identity (self-host name, logo, domains, admins, currency; hosted product name) | **Environment variables** | `lib/app-config.ts`, documented in `.env.local.example`. Hosted company names come from `companies`. |

## The Supabase clients

- `lib/supabase/server.ts` `createClient()`: RLS-scoped. Use for reads that should respect the
  logged-in user's own permissions (a holder's grants and documents).
- `lib/tenant-db.ts` `tenantDb(companyId)` (usually `ctx.db`): service role, pinned to one company.
  Every admin route, agent tool and import uses it.
- `lib/supabase/admin.ts` `createAdminClient()`: **service role, sees every company.** Only the
  files listed in `eslint.config.mjs` may import it, each for a global lookup that is not company
  data (logins, the caller's memberships, a token hash, rate limits).

## Security model (RLS)

- Every tenant table: SELECT only for `authenticated`, scoped by membership. No INSERT, UPDATE or
  DELETE grant for `anon` or `authenticated`.
- A holder sees their own grants, membership and profile, the company facts, and documents linked
  to them. Owners and admins (with aal2 when required) see their whole company.
- `agent_tokens`, `company_secrets`, `webhook_endpoints`, `rate_limits`: no policy, service role only.
- Storage: objects under `<company_id>/`, readable through the same document rule, written only by
  the server (signed upload URLs for that prefix).

See `supabase/migrations/20261206000000_multi_company.sql` and docs/privacy.md.

## Equity math (the important, bug-prone part)

`lib/calculations.ts` is the single home for equity math and is unit-tested
(`lib/calculations.test.ts`):

- `getStrikePrice(grantDate)`: the ONLY place the 409A cutoff lives.
- `effectiveVesting(grant, facts)` (`lib/vesting.ts`): the ONLY place that decides how a grant
  vests. Its own terms, else the company's recorded `default_vesting` fact, else
  `{ recorded: false }`. There is no code fallback: `facts.defaultVesting` is `null` until the
  company records one, and a grant without vesting shows "Vesting not recorded" everywhere
  (dashboard, admin, MCP, REST) with no vested figure.
- Vesting templates (`lib/vesting-templates.ts`): Standard 4y/1y cliff (preselected unless the
  company recorded a default), back-loaded 10/20/30/40, 3y/1y cliff, No vesting (0 months), Custom.
  Every way to create a grant states its vesting through them.
- `calculateVestedPercentage(months, terms)`: nothing before the cliff, then the yearly split
  (or linear) up to `totalMonths`; 0 months = fully vested at grant.
- `calculateEquity(...)`: aggregates grants; `exerciseCost = shares × (strike + BSA_SUBSCRIPTION_PRICE)`.

No company figure lives in code. Figures come from `company_facts` and reach the browser only as
props for logged-in users. See [privacy.md](privacy.md).

## Known structural debt (tracked for later phases)

- `app/admin/admin-client.tsx` still holds the People & grants tab (~1k lines); the other tabs
  live in `components/admin/*`.
- `database.types.ts` is generated, then narrowed by hand for CHECK-constrained columns
  (see its header).
