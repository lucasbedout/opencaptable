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

## What's inside

| Area | What it does |
|---|---|
| `/dashboard` | One employee's equity: breakdown, vesting, rounds, projections, their documents |
| `/admin` → People & grants | Members, roles, grants (admin writes apply directly) |
| `/admin` → Drafted changes | Changes proposed by AI agents. Nothing changes until an admin applies them |
| `/admin` → Documents | Private store (statuts, AG & PV, plans, grant letters, registre, levées), versions, links |
| `/admin` → Activity | Every change in plain English: who, how ("via MCP (Claude Code)"), approved by, document |
| `/admin` → Company | Company facts in effect with their source, connected agents and their mode |
| `/api/mcp` | MCP server for agents (bearer token). REST mirror at `/api/agent/<tool>` |
| `/help` | Help center (articles in `content/help/*.md`, search with ⌘K) and optional AI help chat |

## Local setup

```bash
pnpm install
cp .env.local.example .env.local   # fill in (see the file: every variable is documented)
pnpm dev                           # http://localhost:3000
```

A full local stack with fictitious data (Acme SAS) runs without touching production: see
"Local stack" in [`docs/runbook.md`](docs/runbook.md). `supabase/seed.sql` holds the fake data.

Before opening a PR: `pnpm typecheck && pnpm lint && pnpm test && pnpm build`.

## Help center

One Markdown file per article in `content/help/<topic>/<slug>.md`, with `title`, `description`,
`order` and `tags` in the frontmatter. `content/help/topics.json` sets the topics, their order and
icon. Write `{{company}}` or `{{short}}` for the company name. Use illustrative numbers only: the
real ones are on each person's dashboard. `pnpm test` checks every article loads.

## Configuration

Everything that names the company is an environment variable (`lib/app-config.ts`):
company name, logo, app URL, currency, locale, allowed email domains (empty = invite-only) and
admin emails. The full list with explanations is in [`.env.local.example`](.env.local.example).

## Database

`supabase/migrations/` holds the schema only: one baseline (`20261205000000_baseline.sql`) plus
the changes after it. No migration contains data. Apply with `pnpm db:push`; regenerate types
with `pnpm db:types`.

| Table | Holds |
|---|---|
| `profiles` | People who can log in or hold equity, with role |
| `allocations` | Grants. Soft-cancelled, never deleted |
| `company_facts` | Dated, append-only facts (price, FMV, valuation, pool, vesting, strike tiers, rounds) |
| `documents`, `document_links` | Files in the private bucket `equity-documents`, and what they prove |
| `pending_changes` | The approval inbox for agent writes |
| `equity_audit_log` | Append-only history of every change, written by triggers |
| `agent_tokens` | Hashed agent tokens, scopes, approval or live mode |

## Deployment

Push to `main` deploys to production through Vercel; PRs get preview URLs. A schema change also
needs `pnpm db:push`. Order of operations, rollback and key rotation: [`docs/runbook.md`](docs/runbook.md).
