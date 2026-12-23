# Open Cap Table

[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/themobilefirstco/opencaptable)

Open-source equity portal for startups: every employee logs in and sees their own equity: grants, vesting, strike,
what it could be worth, and the signed documents behind it. Admins manage people and grants,
review the changes AI agents draft, and keep the document store. Every change is audited.

> **No data in the repo.** Grants, company figures and documents live in your own Supabase
> database and private document store, never in code. Don't paste real cap-table data into
> issues, PRs, commits or logs.

Built by [Jeremy Goillot](https://goillot.com) and used in production for a real team's
BSPCE and BSA grants. Website: [opencaptable.dev](https://opencaptable.dev). Licence: [MIT](LICENSE).

> **Contributing or using an AI agent? Start with [`AGENTS.md`](AGENTS.md).** See also
> [`docs/agents-mcp.md`](docs/agents-mcp.md) (agents, approval inbox, documents),
> [`docs/webhooks.md`](docs/webhooks.md) (signed outbound webhooks),
> [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/privacy.md`](docs/privacy.md),
> [`docs/runbook.md`](docs/runbook.md), [`docs/adr/`](docs/adr/) and [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Hosted vs self-host

The same code runs both ways ([ADR-0006](docs/adr/0006-multi-company-tenancy.md)).

| | Hosted (`HOSTED_MODE=true`) | Self-host (default) |
|---|---|---|
| Who | Any startup, free, at app.opencaptable.dev | One company, on its own Supabase + Vercel |
| Sign up | `/signup`: magic link (or Google), then create the company: you are its owner | First sign-in joins the single company if `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` allows it |
| Admins | Per company: owner and admins invite admins or holders by email | `ADMIN_EMAILS`, plus roles set in `/admin` |
| Second factor (passkey or authenticator app) | Required for owners and admins, asked after the first import | Optional (`SELF_HOST_REQUIRE_MFA`) |
| Onboarding | `/onboarding/import`: Excel / CSV or PDF grant letters become drafts you apply | Same page, plus agents and the admin forms |
| Isolation | Every row has `company_id`; RLS by membership and a company-pinned server client; proven by `pnpm test:isolation` | Same code, one company |

Each company's data is isolated: holders see only their own grants, admins only their company,
agent tokens only the company that issued them.

## What's inside

| Area | What it does |
|---|---|
| `/dashboard` | One employee's equity: breakdown, vesting, rounds, projections, their documents. When their grants are in the share register: held, vested, next vesting, the vesting curve, each grant with its terms and signed document |
| `/admin` → People & grants | Members, roles, grants (admin writes apply directly) |
| `/admin` → Drafted changes | Changes proposed by AI agents. Nothing changes until an admin applies them |
| `/admin/holders` | Holders of rights in the register: held, vested, pending signature; new grants and signed documents; Access links a register account to a login, or invites the person |
| `/admin/documents` | Private store, by person or by folder (bylaws, board & shareholder meetings, equity plans, grant letters, share register, fundraising, import files), versions, links |
| `/admin` → Activity | Every change in plain English: who, how ("via MCP (Claude Code)"), approved by, document |
| `/admin` → Company | Company facts in effect with their source, agent tokens (owners create and revoke), the model used to read PDFs |
| `/signup`, `/onboarding` | Hosted: 1. your company 2. import the cap table as drafts 3. secure your account (second factor), then apply |
| `/onboarding/import` | Upload .xlsx / .csv (column mapping, totals check) or PDF grant letters (AI); every row becomes a draft |
| `/mfa` | Add or verify the second factor: a passkey (Face ID, Touch ID, this device) or an authenticator app (TOTP) |
| `/api/mcp` | MCP server for agents (bearer token). REST mirror at `/api/agent/<tool>`, described by `/api/openapi.json` |
| `/admin` → People & grants → Export CSV | The cap table as a spreadsheet, one row per grant (also a holders summary). Every export is audited |
| `/help` | Help center (articles in `content/help/*.md`, search with ⌘K) and optional AI help chat |

## REST API and OpenAPI

Agents can use plain HTTP instead of MCP: every tool is `POST /api/agent/<tool>` with a JSON body
and an agent token. `GET /api/openapi.json` is the OpenAPI 3.1 description of the whole API
(generated from the tool definitions, public, no company data). Details, error codes and the CSV
export: [`docs/agents-mcp.md`](docs/agents-mcp.md#rest-api-and-openapi).

```bash
curl -s https://app.opencaptable.dev/api/openapi.json | jq '.info.title, (.paths | length)'

curl -s -X POST https://app.opencaptable.dev/api/agent/get_cap_table \
  -H "Authorization: Bearer eqa_..." -H "Content-Type: application/json" -d '{}'

curl -s -X POST https://app.opencaptable.dev/api/agent/export_cap_table \
  -H "Authorization: Bearer eqa_..." -H "Content-Type: application/json" \
  -d '{"format": "csv"}' | jq -r .result.csv > cap-table.csv
```

## Local setup

Needs Node 22+ (24 recommended), pnpm 10 and, for the local database, the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) with Docker.

```bash
pnpm install
cp .env.local.example .env.local   # fill in (see the file: every variable is documented)
pnpm dev                           # http://localhost:3000
```

The app always runs on port 3000 locally: `pnpm dev`, `NEXT_PUBLIC_APP_URL`, the local Supabase
Auth config and the isolation suite all use it (the suite takes `OCT_TEST_APP_URL` to point
elsewhere).

A full local stack with fictitious data (Acme SAS and Globex SAS) runs without touching
production: see "Local stack" in [`docs/runbook.md`](docs/runbook.md). `supabase/seed.sql` holds
the fake data.

Before opening a PR: `pnpm typecheck && pnpm lint && pnpm test && pnpm build`, and for anything
touching data access, `pnpm test:isolation` against the local stack (runbook "Isolation tests").

## Self-host: deploy your own

One company on your own Supabase project and Vercel account. About 30 minutes.

### Prerequisites

- Node 22+ (24 recommended) and pnpm 10 (`corepack enable`)
- The [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) (`brew install supabase/tap/supabase` or `npx supabase`)
- A Supabase account (the free plan works) and a Vercel account
- A domain or subdomain for the app, e.g. `equity.example.com` (optional: the Vercel URL works)
- An SMTP sender for login emails (Resend, Postmark, SES, ...)

### 1. Create the Supabase project and the schema

1. Supabase → New project. Pick a region close to your team and keep the database password.
2. From the repo root:

```bash
supabase login
supabase link --project-ref <project-ref>   # the ref is in the project URL
pnpm db:push                                # applies every file in supabase/migrations/
```

Do not run `supabase/seed.sql` on this project: it holds fictitious test data for the local stack.

### 2. Configure Supabase Auth

In the Supabase dashboard:

| Where | Setting |
|---|---|
| Auth → URL Configuration | Site URL `https://<app>`. Redirect URLs: `https://<app>/api/auth/callback**` (add your Vercel preview URL pattern too if you use previews) |
| Auth → Providers → Email | On. Magic link sign-in. "Confirm email" off |
| Auth → Email Templates → Magic Link | Body = the content of `supabase/templates/magic-link.html` |
| Auth → Email Templates → Confirm signup | Same file. The link opens `/auth/confirm` and only its Continue button uses the token, so email scanners cannot burn it |
| Auth → SMTP Settings | Your sender (host, port, user, password, from address). The default Supabase mailer sends only a few emails an hour |
| Auth → Multi-Factor | TOTP on (enroll and verify), WebAuthn on for passkeys (enroll and verify). Needed for admins when `SELF_HOST_REQUIRE_MFA=true` |

`<app>` is the host your team opens, e.g. `equity.example.com`.

### 3. Deploy on Vercel

1. Vercel → Add New → Project → import your fork of this repo. Framework: Next.js. No build
   setting to change.
2. Settings → Environment Variables (Production), from the table below. The app checks the
   required ones at startup (`lib/env.ts`): without them every page answers 503 "Server not
   configured: missing ..." and `/api/health` lists the missing names.
3. Deploy. Then add your domain (Settings → Domains) and set `NEXT_PUBLIC_APP_URL` to it.

| Variable | Needed | What it is |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | **Required** | Supabase project URL (Project Settings > API). |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | **Required** | Supabase anon (public) key. |
| `SUPABASE_SERVICE_ROLE_KEY` | **Required** | Supabase service-role key. Server only, never in the browser. |
| `NEXT_PUBLIC_APP_URL` | Required in production | Public URL of the app, e.g. https://equity.example.com. Magic-link redirects and CSRF checks. Defaults to http://localhost:3000. |
| `SECRETS_ENCRYPTION_KEY` | Required in production | 32 random bytes, base64 (openssl rand -base64 32). Encrypts company model keys; also keys recovery codes when RECOVERY_CODE_PEPPER is unset. |
| `DATA_ENCRYPTION_KEY` | Hosted | 32 random bytes, base64 (openssl rand -base64 32). Encrypts cap-table values and files so the database operator only sees ciphertext ([docs/encryption.md](docs/encryption.md)). Required when HOSTED_MODE=true. Self-host: optional (unset = plaintext). Losing it loses the data. |
| `HOSTED_MODE` | Optional | true: multi-company with self-serve signup (ADR-0006). Unset: self-host, one company. |
| `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` | Self-host | Comma-separated email domains allowed to sign in. |
| `ADMIN_EMAILS` | Self-host | Comma-separated admin emails. The first one to sign in becomes owner. |
| `SELF_HOST_REQUIRE_MFA` | Self-host | true: admins must use a second factor (passkey or authenticator app). |
| `NEXT_PUBLIC_COMPANY_NAME` | Optional | Company name (self-host) or product name on public pages (hosted). |
| `NEXT_PUBLIC_COMPANY_SHORT_NAME` | Optional | Short name. |
| `NEXT_PUBLIC_LOGO_PATH` | Optional | Logo under /public. |
| `NEXT_PUBLIC_CURRENCY` | Optional | EUR (default) or USD. |
| `NEXT_PUBLIC_LOCALE` | Optional | Number and date locale, e.g. en-US. |
| `EXTRA_ALLOWED_ORIGINS` | Optional | Other origins serving the same deployment, comma-separated (CSRF). |
| `NEXT_PUBLIC_GOOGLE_AUTH` | Hosted | true: show Continue with Google (turn the Google provider on in Supabase first). |
| `PUBLIC_HELP_URL` | Hosted | Public help center that /help redirects to. Default https://opencaptable.dev/help. |
| `DB_ALERT_SECRET` | Hosted | Shared with the database (private.ops_config alert_secret): lets it ask the app to email ALERT_EMAIL when someone logs in to the database directly. |
| `AI_GATEWAY_API_KEY` | Optional | Vercel AI Gateway key for the free default model that reads PDF grant letters. |
| `RECOVERY_CODE_PEPPER` | Optional | Keys the hashes of authenticator recovery codes. Falls back to SECRETS_ENCRYPTION_KEY. |
| `MFA_PASSKEYS` | Optional | true: offer passkeys (Face ID, Touch ID, Windows Hello) as a second factor on /mfa. Turn WebAuthn MFA on in Supabase Auth first (runbook, Hosted project setup step 3). |
| `ANTHROPIC_API_KEY` | Optional | Help center assistant. |
| `KB_URL` | Optional | Knowledge base for the MCP tools search_knowledge, get_rules, get_benchmarks. Default https://opencaptable.dev. |
| `CRON_SECRET` | Optional | Protects /api/cron/* (Vercel Cron sends it). Unset: the daily staging cleanup is off. |
| `RESEND_API_KEY` | Optional | Monitoring: send error alerts by email (with ALERT_EMAIL). |
| `ALERT_EMAIL` | Optional | Monitoring: who receives error alerts, comma-separated. |
| `ALERT_FROM` | Optional | Monitoring: sender of error alerts. |
| `ALERT_WEBHOOK_URL` | Optional | Monitoring: Slack-style incoming webhook for error alerts. |
| `REMINDERS_ENABLED` | Hosted | true: the daily cron /api/cron/reminders emails founders stuck at a setup step (Resend). Anything else: dry run, nothing sent. |
| `REMINDER_REPLY_TO` | Hosted | Reply-To of setup reminders. Set: the emails add a 'reply if you're stuck' line. |
| `REMINDERS_MAX_PER_RUN` | Hosted | Most reminder emails per daily run (1 to 200). Default 50. |
| `MAILPIT_API_URL` | Optional | Local tests only: send reminder emails to the local stack's Mailpit instead of Resend. Ignored on Vercel production. |

`HOSTED_MODE`: leave it unset for a self-host. Unset means one company, access decided by
`NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` (who joins on first sign-in, empty = invite-only) and
`ADMIN_EMAILS` (who is admin). `HOSTED_MODE=true` turns the same code into the multi-company
service of app.opencaptable.dev: self-serve signup, roles per company, MFA for every admin, and the
two variables above are ignored ([ADR-0006](docs/adr/0006-multi-company-tenancy.md)).

`vercel.json` schedules a daily cleanup of abandoned import uploads (`/api/cron/cleanup-staging`).
It runs only when `CRON_SECRET` is set (any long random string: `openssl rand -hex 32`).

### 4. First admin

Open `https://<app>/login` with an address listed in `ADMIN_EMAILS`. The first sign-in creates the
company (named from `NEXT_PUBLIC_COMPANY_NAME`) and makes that person its **owner**. Other
`ADMIN_EMAILS` become admins when they sign in; anyone else on an allowed domain becomes a holder.
Then `/admin` → People & grants, or `/onboarding/import` to import an existing cap table.

### 5. Monitoring

- Uptime: point a checker at `GET https://<app>/api/health` (200 when the app and the database
  answer, 503 otherwise, with the missing variable names when the server is not configured).
- Errors are stored in `public.app_errors`. Alerts for a new error: set `RESEND_API_KEY` and
  `ALERT_EMAIL` (`ALERT_FROM` optional), and/or `ALERT_WEBHOOK_URL` (Slack incoming webhook).
  See [runbook "Monitoring"](docs/runbook.md#monitoring).

### Updating

Pull the new version into your fork, run `pnpm db:push` if `supabase/migrations/` changed, and let
Vercel redeploy. Order of operations and rollback: [`docs/runbook.md`](docs/runbook.md).

## Help center

One Markdown file per article in `content/help/<topic>/<slug>.md`, with `title`, `description`,
`order` and `tags` in the frontmatter. `content/help/topics.json` sets the topics, their order and
icon. Write `{{company}}` or `{{short}}` for the company name. Use illustrative numbers only: the
real ones are on each person's dashboard. `pnpm test` checks every article loads.

Hosted mode serves no help center: `/help` and `/help/...` redirect (308) to the public one at
`PUBLIC_HELP_URL` (default `https://opencaptable.dev/help`), and in-app help links point there.
Self-host keeps the in-app help center.

## Configuration

Self-host: everything that names the company is an environment variable (`lib/app-config.ts`):
company name, logo, app URL, currency, locale, allowed email domains (empty = invite-only) and
admin emails. Hosted: `HOSTED_MODE=true`, and each company's name and currency come from the
database. Imports need `AI_GATEWAY_API_KEY` (free default model) and `SECRETS_ENCRYPTION_KEY`
(companies' own keys). Required vs optional: the table in "Self-host: deploy your own" above
(the same list as `lib/env.ts`); every variable is also explained in [`.env.local.example`](.env.local.example).

## Database

`supabase/migrations/` holds the schema only: one baseline (`20261205000000_baseline.sql`) plus
the changes after it. No migration contains data. Apply with `pnpm db:push`; regenerate types
with `pnpm db:types`.

| Table | Holds |
|---|---|
| `companies` | One row per company (tenant): name, currency, plan, MFA required |
| `company_members` | Who belongs to which company: owner, admin or holder, with the name that company records |
| `profiles` | Global identity of a login (id, email). Roles live in `company_members` |
| `allocations` | Grants. Soft-cancelled, never deleted |
| `company_facts` | Dated, append-only facts (price, FMV, valuation, pool, vesting, strike tiers, rounds) |
| `documents`, `document_links` | Files in the private bucket `equity-documents`, and what they prove |
| `pending_changes` | The approval inbox for agent writes |
| `equity_audit_log` | Append-only history of every change, written by triggers |
| `agent_tokens` | Hashed agent tokens of one company each, scopes, approval or live mode |
| `company_usage`, `company_secrets` | Free AI usage per month; a company's own model key, encrypted |

Every table holding company data has `company_id`, read policies by membership, and composite
foreign keys so a row can never point at another company's row.

## Deployment

Push to `main` deploys to production through Vercel; PRs get preview URLs. A schema change also
needs `pnpm db:push`. Order of operations, rollback and key rotation: [`docs/runbook.md`](docs/runbook.md).
