# Runbook

Operational procedures. Commands assume repo root and `pnpm`.

## Deploy

**Preferred — GitHub auto-deploy:** merge to `main`. The Vercel project is connected, so a push
to `main` builds and deploys to production; PRs get preview URLs.

**Manual:** `vercel --prod` from the repo root. Your custom domain auto-aliases.

Always run `pnpm typecheck && pnpm test && pnpm build` first.

> Code and DB deploy separately. If a change includes a migration, apply the migration
> (below) **and** deploy the code, and mind the order: a migration that tightens what the old
> code relies on can briefly break prod until the new code ships. When in doubt, deploy code
> first, then the migration — or ship them close together.

## Rollback

- **Code:** in Vercel → Deployments → promote the previous production deployment. Or
  `git revert` the offending commit and let `main` redeploy.
- **DB:** migrations are forward-only. To undo, write a new migration that reverses the change
  and `pnpm db:push`. Never edit an already-applied migration file.

## Apply a database migration

```bash
# migration files live in supabase/migrations/, named YYYYMMDDHHMMSS_description.sql
pnpm db:push          # supabase db push --linked  (applies pending migrations to prod)
pnpm db:types         # regenerate lib/database.types.ts, then reconcile + commit
```
Link the CLI to your project first (`supabase link`). Prefer name-independent policy changes
(drop-by-query then recreate) for RLS — see `20261205000000_baseline.sql`.

## Verify an RLS / security change

After applying an RLS migration, prove it behaviorally. Pattern: create a throwaway non-admin
user with the service-role client, sign in as them with the anon key, attempt the forbidden
action, assert it fails, then delete the user. (A reusable script lives outside the repo in the
ops scratch area; keep such scripts local — they use the service-role key.)

## Add an employee / allocation

`/admin` → *Add Member* (creates auth user + profile + first grant) or *Add Allocation* (adds a
grant to an existing member). Both write via the service-role client. Strike price is derived
from the grant date — do not type it. Equity is admin-issued; there is no self-service path.

## Local magic-link login

Add `http://localhost:3000/api/auth/callback` to Supabase → Auth → URL Configuration →
Redirect URLs (one-time). Then `pnpm dev` and log in with an address from
`NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` (or one an admin added, if invite-only).

## Local stack (fictitious data, never production)

```bash
# Supabase in Docker with its own project_id and ports (another local project may use the defaults)
cp -R supabase /tmp/equity-local/ && cd /tmp/equity-local
sed -i '' -e 's/^project_id = .*/project_id = "equity-local"/' -e 's/= 5432\([0-9]\)/= 5532\1/' supabase/config.toml
supabase start --workdir /tmp/equity-local      # applies every migration + supabase/seed.sql
supabase status --workdir /tmp/equity-local -o env
```
Then run `next dev` with `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` exported from that output (process env wins over `.env*` files),
plus `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS=acme.test` and `ADMIN_EMAILS=alice@acme.test`.
Seed users: alice (admin), bruno, chloe, david `@acme.test`, password `acme-dev-only`.

## Rotate the Supabase service-role key

Do this whenever the key may have leaked (a script, a log, a screenshot).

1. Supabase → Project Settings → API → roll the `service_role` secret.
2. Update `SUPABASE_SERVICE_ROLE_KEY` in Vercel (all environments) and in local `.env.local`.
3. Redeploy. Confirm admin writes still work and `/admin` → Activity loads.
4. Ensure no script or committed file contains the old (or new) key — they must read it from
   env only.

## Environment

Pull production env locally with `vercel env pull .env.local` (note: this can add a trailing
literal `\n` to `NEXT_PUBLIC_SUPABASE_URL`; strip it in scripts). Required vars are listed in
[`.env.local.example`](../.env.local.example).

## Agent access (MCP)

1. Create a token (shown once, only its hash is stored). Needs the Supabase URL and
   service-role key in an env file (`vercel env pull .env.prod --environment=production`):
   `node --env-file=.env.prod bin/agent-token.mjs create <name> read write`
2. Connect an agent:
   `claude mcp add --transport http equity <NEXT_PUBLIC_APP_URL>/api/mcp --header "Authorization: Bearer <token>"`
3. New tokens are in **approval mode**: their writes wait in `/admin` → Drafted changes.
   `... agent-token.mjs mode <name> live` lets a trusted agent write directly; `mode <name> approval` reverts.
4. Revoke: `... agent-token.mjs revoke <name>`; list: `... list`.

Undo a bad change: `update_grant` / `cancel_grant` / a newer `company_facts` row, using the
`before` values from `get_audit_log`. Full guide: [agents-mcp.md](agents-mcp.md).

## Migration history

`20261205000000_baseline.sql` is the full schema. A new database runs every file in
`supabase/migrations/` in order (`pnpm db:push`, or `supabase start` locally).
