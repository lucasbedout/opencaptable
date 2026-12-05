# Contributing

Small team, real cap-table data. These rules keep it safe and easy to change.

## Setup

```bash
pnpm install
cp .env.local.example .env.local   # fill Supabase values (your Supabase project, see .env.local.example)
pnpm dev
```
Node ≥ 20, pnpm 9 (see `.nvmrc` / `packageManager`). Read [`AGENTS.md`](AGENTS.md) before your
first change.

## Workflow

1. Branch off `main` (e.g. `fix/vesting-boundary`, `docs/runbook`).
2. Make the change. Keep equity math in `lib/calculations.ts`; company figures live in
   `company_facts` — don't duplicate them in code.
3. Add/adjust tests for anything touching the equity math.
4. Run the full check locally:
   ```bash
   pnpm typecheck && pnpm lint && pnpm test && pnpm build
   ```
5. Open a PR. CI runs the same checks; a green CI is required. Fill in the PR template.
6. Merge to `main` → Vercel auto-deploys. Schema changes also need `pnpm db:push`
   (see [runbook](docs/runbook.md)).

## Non-negotiables

- **Never** put real names+shares, strike prices, or investor amounts in code comments,
  commits, PRs, issues, or logs.
- No company figure in client components or help text. Pass figures from server components as
  props. See `docs/privacy.md`.
- Strike price is derived from the grant date via `getStrikePrice()` — never hardcode it.
- Equity writes are admin-only. Don't add self-service write paths.
- Don't commit secrets. `.env*`, `/scripts/`, and root `_*.mjs` are gitignored — keep it that way.

## Commit / PR style

- Conventional-ish: `fix:`, `feat:`, `docs:`, `chore:`, `refactor:`, `test:`.
- Explain the *why* in the body. Reference an ADR if you're making a design decision.
