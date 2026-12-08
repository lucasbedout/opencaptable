# Open Cap Table

Open-source equity portal for startups: every employee logs in and sees their own equity: grants, vesting, strike,
what it could be worth, and the signed documents behind it. Admins manage people and grants,
review the changes AI agents draft, and keep the document store. Every change is audited.

> **No data in the repo.** Grants, company figures and documents live in your own Supabase
> database and private document store, never in code. Don't paste real cap-table data into
> issues, PRs, commits or logs.

Built and used in production by [The Mobile First Company](https://withallo.com) for its own
team. Website: [opencaptable.dev](https://opencaptable.dev). Licence: [MIT](LICENSE).

> **Contributing or using an AI agent? Start with [`AGENTS.md`](AGENTS.md).** See also
> [`docs/agents-mcp.md`](docs/agents-mcp.md) (agents, approval inbox, documents),
> [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/privacy.md`](docs/privacy.md),
> [`docs/runbook.md`](docs/runbook.md), [`docs/adr/`](docs/adr/) and [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Hosted vs self-host

The same code runs both ways ([ADR-0006](docs/adr/0006-multi-company-tenancy.md)).

| | Hosted (`HOSTED_MODE=true`) | Self-host (default) |
|---|---|---|
| Who | Any startup, free, at app.opencaptable.dev | One company, on its own Supabase + Vercel |
| Sign up | `/signup`: magic link (or Google), then create the company: you are its owner | First sign-in joins the single company if `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` allows it |
| Admins | Per company: owner and admins invite admins or holders by email | `ADMIN_EMAILS`, plus roles set in `/admin` |
| Authenticator (TOTP) | Required for owners and admins | Optional (`SELF_HOST_REQUIRE_MFA`) |
| Onboarding | `/onboarding/import`: Excel / CSV or PDF grant letters become drafts you apply | Same page, plus agents and the admin forms |
| Isolation | Every row has `company_id`; RLS by membership and a company-pinned server client; proven by `pnpm test:isolation` | Same code, one company |

Each company's data is isolated: holders see only their own grants, admins only their company,
agent tokens only the company that issued them.

## What's inside

| Area | What it does |
|---|---|
| `/dashboard` | One employee's equity: breakdown, vesting, rounds, projections, their documents |
| `/admin` → People & grants | Members, roles, grants (admin writes apply directly) |
| `/admin` → Drafted changes | Changes proposed by AI agents. Nothing changes until an admin applies them |
| `/admin` → Documents | Private store (statuts, AG & PV, plans, grant letters, registre, levées), versions, links |
| `/admin` → Activity | Every change in plain English: who, how ("via MCP (Claude Code)"), approved by, document |
| `/admin` → Company | Company facts in effect with their source, agent tokens (owners create and revoke), the model used to read PDFs |
| `/signup`, `/onboarding` | Hosted: create an account and a company, set up the authenticator, import the cap table |
| `/onboarding/import` | Upload .xlsx / .csv (column mapping, totals check) or PDF grant letters (AI); every row becomes a draft |
| `/mfa` | Enroll or verify the authenticator (TOTP) |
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

```bash
pnpm install
cp .env.local.example .env.local   # fill in (see the file: every variable is documented)
pnpm dev                           # http://localhost:3000
```

A full local stack with fictitious data (Acme SAS and Globex SAS) runs without touching
production: see "Local stack" in [`docs/runbook.md`](docs/runbook.md). `supabase/seed.sql` holds
the fake data.

Before opening a PR: `pnpm typecheck && pnpm lint && pnpm test && pnpm build`, and for anything
touching data access, `pnpm test:isolation` against the local stack (runbook "Isolation tests").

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
(companies' own keys). The full list with explanations is in [`.env.local.example`](.env.local.example).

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
