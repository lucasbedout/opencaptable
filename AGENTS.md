# AGENTS.md: operating manual for this repo

This file is the entry point for anyone (human or AI agent) changing Open Cap Table. Read it before editing. It is intentionally short; deep detail lives in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/runbook.md`](docs/runbook.md),
and [`docs/adr/`](docs/adr/).

> `CLAUDE.md` points here. Keep this file the single source of truth for repo-local
> agent instructions.

## What this app is

A self-hosted tool where every employee of a company logs in and sees their own equity grant (shares, type,
strike, vesting, exit scenarios, the documents behind it). Admins manage people and grants and
review what agents propose. The **database** holds real cap-table data; this repo holds none.

- Stack: Next.js 16 (App Router, React 19), TypeScript (strict), Tailwind 4, Supabase
  (Postgres + Auth), Vercel. Package manager: **pnpm**.
- Docs and demo: https://opencaptable.dev

## Golden rules (violating these has caused real bugs / leaks)

1. **Never paste real cap-table data** (names + share counts, strike prices, investor
   amounts) into issues, PRs, commit messages, or logs.
2. **Strike price is derived from the grant date. Never hardcode it.** The rule lives in
   ONE place: `getStrikePrice(date, facts.strikeTiers)` in `lib/calculations.ts`, driven by
   the `strike_tiers` row in `company_facts`. Agents pass the strike from the document; a
   mismatch is a warning. See [ADR-0002](docs/adr/0002-strike-tiers-by-grant-date.md).
3. **No company figure in code, and none in browser bundles.** Figures live in `company_facts`.
   Every JavaScript file is public, even for pages behind login; server-only modules start with
   `import "server-only"`. Company identity (name, logo, domains, admins) comes from env
   (`lib/app-config.ts`). Client components get figures as
   props from server components (`CompanyFactsProvider`, `app/admin/page.tsx`). Help articles
   use illustrative numbers only. See [docs/privacy.md](docs/privacy.md).
4. **Equity data lives in the database, written by agents.** Grants (`allocations`) and
   company facts (`company_facts`: share price, FMV, valuation, fully diluted shares, pool,
   vesting default, strike tiers, rounds, scenarios) are never hard-coded. Agents write via
   `/api/mcp` with a scoped token; every change is audited by a DB trigger; nothing is hard
   deleted. See [ADR-0003](docs/adr/0003-agents-write-equity-to-db.md) (supersedes ADR-0001).
5. **Equity writes are admin-only.** Employees are read-only on their allocations
   (enforced by RLS + API). Do not add self-service equity writes.
6. **Agents propose, admins dispose.** Agent tokens are in approval mode by default: their writes
   wait in `pending_changes`. Do not add a path that applies an agent write without an admin,
   except a token an admin explicitly set to `live`. See [ADR-0004](docs/adr/0004-approval-inbox-and-documents.md).
7. **Documents are never deleted** and a holder only ever sees documents linked to them. An owner
   can archive one: it is hidden from holders and from the default admin list, the row and the file
   stay, and the owner can restore it (`documents.archived_at`, audited).
8. **Nobody sees another company's data** ([ADR-0006](docs/adr/0006-multi-company-tenancy.md)).
   Every table holding company data has `company_id` and membership-based RLS. Server code
   reaches company data only through `tenantDb(companyId)` / `ctx.db` (never the raw
   service-role client: ESLint blocks it). The active company comes from the session
   (`requireCompany()`), an agent's from its token. A new table or route needs isolation tests in
   `tests/isolation/`.

9. **The database operator never reads a cap table** ([docs/encryption.md](docs/encryption.md)).
   Cap-table columns and files are encrypted in the app (`DATA_ENCRYPTION_KEY`). Never filter, sort
   or sum them in SQL; update them one row id at a time; never hand out a raw Storage URL. A new
   column holding a figure goes into `ENCRYPTED_COLUMNS` (lib/field-codec.server.ts).

## Where things live

| You want to change… | Edit |
|---|---|
| Vesting math, strike derivation, exercise cost | `lib/calculations.ts` (has tests: keep them green) |
| How a grant vests (own terms, recorded default, or "not recorded") | `lib/vesting.ts` `effectiveVesting` (never invent a schedule) |
| Vesting templates offered when a grant is created | `lib/vesting-templates.ts` |
| Valuation / share price / vesting schedule / strike tiers | `company_facts` table (loader: `lib/company-facts.server.ts`) |
| Agent MCP / REST tools | `lib/agent/tools.ts`, `app/api/mcp`, `app/api/agent/[tool]` (guide: `docs/agents-mcp.md`) |
| Agent tokens | `bin/agent-token.mjs` (create / list / revoke) |
| Approval inbox for agent writes | `lib/agent/approvals.ts`, `/admin` → Drafted changes |
| Documents | `lib/documents.server.ts`, `/admin/documents` (by person: `lib/documents-by-person.ts`, loaded by `lib/documents-by-person.server.ts`; by folder), `/api/documents/[id]` |
| Invite emails (same-domain rule, caps per company, operator alert) and refused temporary inbox domains | `lib/invite-email.server.ts` (the one sender), `lib/invite-domain.ts`, `lib/invite-limits.ts`, `lib/disposable-email.server.ts` (list: `lib/disposable-email/`, refresh `node bin/refresh-disposable-domains.mjs`) |
| Invitations must be accepted (`company_members.status` invited / active / declined, accept and decline cards, 30-day block after a decline) | `lib/invitations.server.ts`, `app/invitations`, `app/api/invitations`, `membershipsOf` / `invitationsOf` in `lib/tenant.ts`, migration `20261209010000_invite_acceptance.sql`, runbook "Invitations must be accepted". A new path that adds someone else to a company inserts `status: newMemberStatus()` |
| No links in names (company names, people's names) | `containsLinkOrEmail` / `nameLinkError` in `lib/validation.ts` |
| Who can log in, admins, company name | Hosted: `company_members` (`/admin` → Invite). Self-host: env vars, read by `lib/app-config.ts` / `lib/auth-config.ts` / `lib/self-host.server.ts` |
| Which columns are encrypted, and how (operator sees ciphertext only) | `lib/field-codec.server.ts`, `lib/field-crypto.server.ts`, [docs/encryption.md](docs/encryption.md) |
| Tenancy (company context, scoped client) | `lib/tenant.ts`, `lib/tenant-db.ts`, ADR-0006 |
| OCF (Open Cap Format) import / export | `lib/ocf/*`, `lib/import/ocf.server.ts`, `/api/admin/export/ocf` ([docs/ocf.md](docs/ocf.md)) |
| Instrument labels (BSPCE, BSA, ABSA, BSA AIR, shares...) -> kinds | `lib/instruments.ts` (explicit alias table, tested; never substring-match a type) |
| Shareholder register (accounts, classes, pools, movements, dated cap table) | `lib/register/*` (`ledger.ts` derives every figure; `validate.ts` checks every posting, the SQL register writers only lock, version, number and insert; every register value is encrypted), `/api/admin/register/*`, `/api/register/me`, ADR-0007 |
| Register reports and evidence | `lib/register/reports.ts` (pure, French labels), `export.server.ts` (xlsx/pdf), `reports.server.ts` (evidence, hash check, valuations), `/api/admin/register/reports`, `/api/admin/register/evidence`, `/api/register/me/statement` |
| A holder's equity (own page, admin Holders pages, access) | `lib/register/holder-equity.ts` (pure: grants, vesting, curve, signature), `holder-access.ts` (which login matches an account), `holder-equity.server.ts` (own account only, or admin), `components/holder-equity.tsx` (same parts for the holder and the admin), `/api/admin/register/holders`. A grant counts once posted; without a `signed_original` on the grant (`register_evidence`, entity `grant`) it is pending signature |
| Register privacy and recovery | docs/privacy.md "Personal data in the register", docs/recovery.md, `bin/storage-backup.mjs`, `bin/restore-drill.sh` (wipes the LOCAL stack), `lib/register/privacy.test.ts` (no AI, no values in logs), `/api/cron/register-import-purge` |
| Register import (any source, by an agent) | `lib/agent/register-tools.ts` (`check_register_import`, `import_register`, `get_register`, `list_register_operations`), `lib/register/import/*` (`fields.ts` the record fields, `payload.ts` the JSON, `plan.ts` decides what is written), `register_import_publish()`, docs/register-import.md. No product-specific format and no import screen: the agent maps the source. Tests use `synthetic-payload.ts` only. |
| Signup, onboarding, cap-table import | `app/signup`, `app/onboarding`, `lib/import/*`, `import_cap_table` in `lib/agent/tools.ts` |
| Setup checklist ("Finish setting up", 5 steps from real state), import template and sample data | `lib/setup/checklist.ts` (pure, tested), `lib/setup/state.server.ts` (`company_setup_state`), `components/setup/*`, `lib/import/sample.ts` (the fictional CSV; drafts via `onboarding:sample`, never applied: `applyChange`), `/api/onboarding/template`, `/api/onboarding/sample` |
| Setup reminder emails (daily cron, dry run unless `REMINDERS_ENABLED=true`, signed unsubscribe) | `lib/reminders/select.ts` (rules, tested), `lib/reminders/email.ts` (template, tested; preview `bin/preview-reminders.mjs`), `lib/reminders/run.server.ts`, `/api/cron/reminders`, `/unsubscribe`, `/api/email/unsubscribe`, runbook "Setup reminders". Never a cap-table value in an email |
| DB schema | add a migration in `supabase/migrations/`, then `pnpm db:push` |
| RLS policies | a migration (see `20261205000000_baseline.sql` for the pattern) |
| Help center articles | `content/help/<topic>/<slug>.md` (Markdown + frontmatter), topics in `content/help/topics.json`. Loader: `lib/help.server.ts` |
| Admin screens | `app/admin/` |
| Employee dashboard | `app/dashboard/` |

## Common tasks

**Run locally**
```bash
pnpm install
cp .env.local.example .env.local   # every variable is documented in the file
pnpm dev                           # http://localhost:3000
```
Magic-link login needs the local callback URL registered in Supabase Auth → URL
Configuration. Add `http://localhost:3000/api/auth/callback` there (see runbook).

**Add a member / allocation** → `/admin` (admin login) → *Add Member* / *Add Allocation*.
Both write to Supabase via the service-role client. Equity is admin-issued; there is no
self-service path.

**Change an equity rule** → edit `lib/calculations.ts` (figures live in `company_facts`), update
`lib/calculations.test.ts`, run `pnpm test`. Never edit strike/vesting in more than one place.

**Deploy** → see [runbook](docs/runbook.md). Push to `main` (GitHub → Vercel auto-deploy) or
`vercel --prod`. Always `pnpm build` first. A schema change also needs `pnpm db:push`.

## Before you say "done"

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm build
pnpm test:isolation   # data access changes: local stack + app on :3000 (runbook "Isolation tests")
```
For DB/RLS changes, run the local stack (runbook "Local stack") and check the behaviour with the
Acme seed users before touching production. Evidence before claims.

## Gotchas (these have bitten people)

- **`vercel env pull` serializes `NEXT_PUBLIC_SUPABASE_URL` with a trailing literal `\n`.**
  Strip it when reading env in scripts (`.replace(/\\n/g,'').trim()`).
- **`database.types.ts` is generated then narrowed.** After a schema change run `pnpm db:types`
  and re-apply the literal unions noted in its header.
- **Migrations hold schema only.** Test data goes in `supabase/seed.sql` (fictitious Acme SAS),
  which runs only on a local `supabase db reset`. Never add a migration that inserts real people.
- **Timezone:** grant dates are `YYYY-MM-DD` (UTC midnight) but some math reads local
  `getMonth()`; be careful at month/cliff boundaries.
- **Agent writes return `pending_approval`.** That is approval mode working, not a bug. Live
  mode is per token: `bin/agent-token.mjs mode <name> live`.
