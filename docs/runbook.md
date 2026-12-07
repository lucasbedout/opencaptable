# Runbook

Operational procedures. Commands assume repo root and `pnpm`.

## Deploy

**Preferred: GitHub auto-deploy.** merge to `main`. The Vercel project is connected, so a push
to `main` builds and deploys to production; PRs get preview URLs.

**Manual:** `vercel --prod` from the repo root. Your custom domain auto-aliases.

Always run `pnpm typecheck && pnpm test && pnpm build` first.

> Code and DB deploy separately. If a change includes a migration, apply the migration
> (below) **and** deploy the code, and mind the order: a migration that tightens what the old
> code relies on can briefly break prod until the new code ships. When in doubt, deploy code
> first, then the migration, or ship them close together.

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
(drop-by-query then recreate) for RLS: see `20261205000000_baseline.sql`.

## Verify an RLS / security change

After applying an RLS migration, prove it behaviorally. Pattern: create a throwaway non-admin
user with the service-role client, sign in as them with the anon key, attempt the forbidden
action, assert it fails, then delete the user. (A reusable script lives outside the repo in the
ops scratch area; keep such scripts local: they use the service-role key.)

## Add an employee / allocation

`/admin` → *Add Member* (creates auth user + profile + first grant) or *Add Allocation* (adds a
grant to an existing member). Both write via the service-role client. Strike price is derived
from the grant date: do not type it. Equity is admin-issued; there is no self-service path.

## Local magic-link login

Add `http://localhost:3000/api/auth/callback` to Supabase → Auth → URL Configuration →
Redirect URLs (one-time). Then `pnpm dev` and log in with an address from
`NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` (or one an admin added, if invite-only).

## Local stack (fictitious data, never production)

```bash
# Supabase in Docker with its own project_id and ports (another local project may use the defaults)
mkdir -p /tmp/oct-local && cp -R supabase /tmp/oct-local/ && cd /tmp/oct-local
sed -i '' -e 's/^project_id = .*/project_id = "oct-local"/' -e 's/= 5432\([0-9]\)/= 5632\1/' supabase/config.toml
supabase start --workdir /tmp/oct-local      # applies every migration + supabase/seed.sql
supabase status --workdir /tmp/oct-local -o env > /tmp/oct-local/env.txt
```

Run the app on port 4022 with the local keys (process env wins over `.env*` files):

```bash
set -a; . /tmp/oct-local/env.txt; set +a
NEXT_PUBLIC_SUPABASE_URL=$API_URL NEXT_PUBLIC_SUPABASE_ANON_KEY=$ANON_KEY SUPABASE_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY \
NEXT_PUBLIC_APP_URL=http://localhost:4022 HOSTED_MODE=true \
SECRETS_ENCRYPTION_KEY=$(openssl rand -base64 32) pnpm exec next dev -p 4022
```

Self-host mode instead: drop `HOSTED_MODE` and set `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS=acme.test`
and `ADMIN_EMAILS=alice@acme.test`.

Seed (two fictitious companies): Acme SAS (alice owner; bruno, chloe, david holders) and Globex SAS
(gaston owner; helene, igor holders); zoe@both.test is a holder in both. Password `acme-dev-only`.
Both companies require MFA: alice and gaston have a TOTP factor with the local-only secret
`OCTLOCALDEVONLYTOTPSECRETACMEXYZ` (any authenticator app, or `totp()` in
`tests/isolation/helpers.ts`). Magic-link emails land in the local mail catcher
(`MAILPIT_URL` / `INBUCKET_URL` in env.txt).

Gotchas:

- After `supabase db reset`, Storage can answer 502 through the gateway: `docker restart
  supabase_kong_<project_id>`.
- After `supabase start`, if magic-link emails use the default template (a `/auth/v1/verify` link
  instead of `/api/auth/callback?...&token_hash=`), Auth fetched the template before the gateway was
  up: `docker restart supabase_auth_<project_id>`.

## Isolation tests

The proof that no company sees another. Local stack only: the suite refuses any host that is not
`localhost` / `127.0.0.1`.

```bash
set -a; . /tmp/oct-local/env.txt; set +a     # API_URL, ANON_KEY, SERVICE_ROLE_KEY, MAILPIT_URL
# app running on http://localhost:4022 with HOSTED_MODE=true (see above)
pnpm test:isolation                            # rls + api + mcp + signup flow
OCT_TEST_LLM=1 pnpm test:isolation             # + one real PDF extraction (needs AI_GATEWAY_API_KEY in the app)
```

| File | Proves |
|---|---|
| `tests/isolation/rls.test.ts` | Postgres alone: each persona reads only its company's rows, cannot write any table, cannot read, list, guess or upload another company's storage objects; composite keys refuse cross-company links |
| `tests/isolation/api.test.ts` | Every admin route, holder route, document download and company switch; every MCP tool and the REST mirror per token; forged cookies, headers and arguments |
| `tests/isolation/signup-flow.test.ts` | Two new companies sign up, enroll TOTP, import an .xlsx, apply the drafts; holders see only their grant; zero cross-visibility; free AI cap |

## Regenerate types

```bash
supabase gen types typescript --local --workdir /tmp/oct-local --schema public > /tmp/types.gen.ts
python3 bin/narrow-db-types.py /tmp/types.gen.ts lib/database.types.ts
```

## Hosted project (app.opencaptable.dev): one-time setup

Use a NEW Supabase project for hosted mode, never the self-host one of a company.

1. Apply the schema: `supabase link --project-ref <ref>` then `pnpm db:push`. Do not run
   `supabase/seed.sql` there.
2. Auth → Providers: Email on (magic link), "Confirm email" off. Google optional
   (then set `NEXT_PUBLIC_GOOGLE_AUTH=true`).
3. Auth → Multi-Factor: TOTP enabled (enroll and verify).
4. Auth → URL Configuration: Site URL `https://app.opencaptable.dev`; Redirect URLs
   `https://app.opencaptable.dev/api/auth/callback**` (plus preview URLs if used).
5. Auth → Email Templates: Magic Link and Confirm signup body = `supabase/templates/magic-link.html`
   (link `{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=email`). The template names the
   company and the inviter for invites (`{{ .Data.invite_company }}`, `{{ .Data.invite_from }}`, set
   by the invite and cleared at the next sign-in). The link opens `/auth/confirm`; only its
   Continue button (POST) uses the token, so email scanners do not burn it. No redirect URL change:
   links still go through `/api/auth/callback`.
6. Auth → SMTP: a real sender (Supabase's default mailer is rate-limited to a few emails an hour).
7. Vercel env (Production): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
   `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_APP_URL=https://app.opencaptable.dev`,
   `HOSTED_MODE=true`, `AI_GATEWAY_API_KEY`, `SECRETS_ENCRYPTION_KEY` (`openssl rand -base64 32`),
   `NEXT_PUBLIC_COMPANY_NAME="Open Cap Table"`. Leave `ADMIN_EMAILS` and
   `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` empty. Optional: `PUBLIC_HELP_URL` (where `/help` redirects,
   default `https://opencaptable.dev/help`) and `KB_URL` (knowledge base for the MCP tools, default
   `https://opencaptable.dev`).
8. Check: `pg_policies` lists only membership-based SELECT policies; `role_table_grants` shows no
   INSERT/UPDATE/DELETE for `anon` / `authenticated` on public tables.

## Self-host upgrade to multi-company

`pnpm db:push` applies `20261206000000_multi_company.sql`. With data present it creates one
company, moves every row into it, makes former admins admins (the earliest becomes owner) and
everyone else holders, with MFA off (`SELF_HOST_REQUIRE_MFA=true` turns it on for a fresh install;
for an existing one set `companies.require_mfa`). Keep `HOSTED_MODE` unset. Deploy the code with the
migration: the old code does not know `company_id`.

## Rotate the Supabase service-role key

Do this whenever the key may have leaked (a script, a log, a screenshot).

1. Supabase → Project Settings → API → roll the `service_role` secret.
2. Update `SUPABASE_SERVICE_ROLE_KEY` in Vercel (all environments) and in local `.env.local`.
3. Redeploy. Confirm admin writes still work and `/admin` → Activity loads.
4. Ensure no script or committed file contains the old (or new) key: they must read it from
   env only.

## Environment

Pull production env locally with `vercel env pull .env.local` (note: this can add a trailing
literal `\n` to `NEXT_PUBLIC_SUPABASE_URL`; strip it in scripts). Required vars are listed in
[`.env.local.example`](../.env.local.example).

## Agent access (MCP)

1. Create a token (shown once, only its hash is stored): owners use `/admin` → Company →
   Connected agents. Or the CLI, with the Supabase URL and service-role key in an env file
   (`vercel env pull .env.prod --environment=production`):
   `node --env-file=.env.prod bin/agent-token.mjs create <name> read write` (add
   `--company <uuid>` when the database holds several companies)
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

## Monitoring

No third-party service: errors stay in our own database.

- **Server errors** (pages, route handlers, server actions) are caught by `instrumentation.ts`
  (`onRequestError`). **Browser errors** shown by an error screen are sent to `POST /api/errors`
  (rate-limited, 8 KB max).
- Both land in `public.app_errors` (service role only, RLS on, no policies), scrubbed first: emails,
  agent tokens, API keys, JWTs and sign-in tokens in URLs are removed (`lib/monitoring.ts`).
- Errors are grouped by a fingerprint (message and route with ids and numbers removed). The **first
  occurrence of a fingerprint in 24 hours sends an alert**:
  - email through Resend when `RESEND_API_KEY` and `ALERT_EMAIL` are set (`ALERT_FROM` optional,
    default `OpenCaptable alerts <alerts@mail.opencaptable.dev>`);
  - a JSON `{ "text": ... }` POST to `ALERT_WEBHOOK_URL` (a Slack incoming webhook works as is).
- **Uptime:** `GET /api/health` answers 200 `{ ok, db, ms, release }` when the app and the database
  respond, 503 otherwise. Point any uptime checker at it every minute.

Read recent errors:

```sql
select fingerprint, count(*) as n, max(created_at) as last_seen, min(message) as message, min(path) as path
from public.app_errors
where created_at > now() - interval '7 days'
group by fingerprint
order by last_seen desc;
```
