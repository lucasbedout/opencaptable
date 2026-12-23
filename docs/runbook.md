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

Run the app on port 3000 (the one local port everywhere) with the local keys (process env wins over `.env*` files):

```bash
set -a; . /tmp/oct-local/env.txt; set +a
NEXT_PUBLIC_SUPABASE_URL=$API_URL NEXT_PUBLIC_SUPABASE_ANON_KEY=$ANON_KEY SUPABASE_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY \
NEXT_PUBLIC_APP_URL=http://localhost:3000 HOSTED_MODE=true \
SECRETS_ENCRYPTION_KEY=$(openssl rand -base64 32) pnpm dev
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
# app running on http://localhost:3000 with HOSTED_MODE=true (see above).
# Another port: OCT_TEST_APP_URL=http://localhost:<port> pnpm test:isolation
pnpm test:isolation                            # rls + api + mcp + signup flow
OCT_TEST_LLM=1 pnpm test:isolation             # + one real PDF extraction (needs AI_GATEWAY_API_KEY in the app)
```

| File | Proves |
|---|---|
| `tests/isolation/rls.test.ts` | Postgres alone: each persona reads only its company's rows, cannot write any table, cannot read, list, guess or upload another company's storage objects; composite keys refuse cross-company links |
| `tests/isolation/api.test.ts` | Every admin route, holder route, document download and company switch; every MCP tool and the REST mirror per token; forged cookies, headers and arguments |
| `tests/isolation/register-setup.test.ts` | Register accounts, classes and pools: holders read only their linked account, members only their company's classes and pools, no session writes, nothing deleted, cross-company links refused; creating an account creates no login and sends no email |
| `tests/isolation/register-movements.test.ts` | Register movements: a party reads only its own side of an operation, other companies and anon read nothing, no session can post or rewrite, the service role cannot rewrite or delete posted operations, admin routes stay in the company |
| `tests/isolation/register-ledger.test.ts` | The register on the database: the acceptance scenario (issue, BSA AIR, split, conversion; 230 issued, 250 fully diluted; each holder before and after each event), transfer, backdated entries, corrections, pending and completed exercise (exactly once), pools, retries, gapless numbers under concurrency, no partial posting |
| `tests/isolation/register-holders.test.ts` | Holders' equity: only an admin of the company records a grant (once per request) or its signed document; an account shows nothing until an admin links it; the signed document opens for the grant's holder only, and closes when the link is removed, the account unlinked or the file archived; what is filed on the account stays with the admins |
| `tests/isolation/register-reports.test.ts` | Register reports and evidence: admin downloads in both formats with no names in file names, other companies' accounts refused, holders and admins without MFA refused, a holder's statement holds only their own account, evidence only inside its company and at an unaltered file, links never edited or deleted, a tampered or missing file found by the hash check, valuations append-only and admin-only |
| `tests/isolation/register-privacy.test.ts` | Register access is invite-only (a signed-in person in no company gets `no_company` on every register route and reads no register table or bucket, even with a forged company cookie); every admin register route needs MFA; importing holders with emails creates no login or membership; the staging cron needs its secret and purges every company while keeping published originals intact |
| `tests/isolation/register-import.test.ts` | Register import with synthetic payloads: acceptance scenario through the importer, original kept with a matching hash, same payload refused, a second export adds nothing, a failure midway writes nothing, stale review refused, concurrent publishes post once, open problems block, staging encrypted per company and purged at expiry, staged data admin-only (RLS, bucket, scoped client); agent tools over MCP and REST: dry run writes nothing, malformed payload and open problems refused, approval mode drafts then applies once, a later export adds only what is new, another company's token sees nothing |
| `tests/isolation/encryption.test.ts` (register part) | After admin API writes (accounts, classes, pool, issuance, split, exercise) and an agent import, every register table and its audit copies hold no plaintext quantity, price, name or address; holders read only number, kind, dates, quantity and class name; two concurrent postings keep gapless numbers |
| `tests/isolation/encryption.test.ts` | Field encryption: after app writes, the service-role view holds only `enc:v1` values and encrypted files; the app reads every figure back. Needs `DATA_ENCRYPTION_KEY` in the app (skip with `OCT_TEST_ENCRYPTION=off`) |
| `tests/isolation/invite-limits.test.ts` | Temporary inbox addresses get no sign-in link for a new account and cannot create a company; an invite to another domain than the inviter's adds the member with no email; a new company's 11th same-domain invite of the day adds the member without an email; a parallel burst never passes the cap. Optional `OCT_TEST_ALERT_FILE` checks the operator alert |
| `tests/isolation/signup-flow.test.ts` | Two new companies sign up, enroll TOTP, import an .xlsx, apply the drafts; holders see only their grant; zero cross-visibility; free AI cap |
| `tests/isolation/mfa-later.test.ts` | Second factor later: a not-enrolled owner uploads and drafts for their own company at aal1, gets 403 on every `/api/admin/*` route and on apply; an owner with a factor at aal1 gets 403 on the import routes; holders 403 everywhere; another company's staging handle 404; the funnel events |
| `tests/isolation/activation.test.ts` | Setup checklist on /onboarding and /dashboard follows real state; the template is the sample; sample drafts are labelled, never count as an import, cannot be applied (even at aal2) and are discarded in one click, only in their own company; the reminder cron needs its secret, its dry run returns ids and steps only and sends nothing; enabled (app with `REMINDERS_ENABLED=true` and `MAILPIT_API_URL`, `OCT_TEST_REMINDERS=1` here) one email per founder with the right step, unsubscribe headers and no figure, none to holders or opted-out founders; unsubscribe page and one-click; a set-up company is never a candidate. Needs `DB_URL` and `CRON_SECRET` exported |

The register suites write through the app's codec in the test process: export the app's
`DATA_ENCRYPTION_KEY` (and `HOSTED_MODE`, `CRON_SECRET`) in the shell that runs
`pnpm test:isolation`, or the app cannot read what the tests wrote.

## Backup and restore

See [`docs/recovery.md`](recovery.md). In short:
- The database dump and the bucket backup (`node bin/storage-backup.mjs backup <dir>`) go
  together, encrypted, in the project's region.
- After any restore, run **Verify document hashes** (Admin → Register → Evidence).
- `bin/restore-drill.sh` rehearses the whole procedure on the local stack. It wipes it.

## Invite emails (hosted)

Hosted mode only (self-host emails from its own domain). All in `lib/invite-email.server.ts`; the person
is always added, only the email is held back, and the admin gets the sign-in link to share.

1. Same domain: an invite email only goes to the inviter's own email domain or a subdomain of it.
   An inviter on a free or personal provider (`lib/invite-domain.ts` `FREE_MAIL_DOMAINS`) or a
   temporary inbox never sends invite emails. Reason `other_domain` / `personal_inviter`; not counted,
   no alert.
2. Caps: a company younger than 7 days sends 10 per rolling 24 hours and 25 in its first week, then
   100 per 24 hours (`lib/invite-limits.ts`, counter `public.reserve_invite_email`). Reason `cap`.
   The first cap hit of the day emails `ALERT_EMAIL` (company id, age, counts, recipient domains).
3. Per recipient, across all companies: 1 invite email per address per rolling 24 hours and 3 per 7
   days (`inviteRecipientDecision`, counter `public.reserve_invite_recipient` on an HMAC-SHA256 of the
   lowercased address keyed from `SECRETS_ENCRYPTION_KEY`, never the address). Checked before the
   company caps and not counted against them. Reason `recipient_cap`.
4. A company name that reads as a link (rows older than the name check): no email (reason `name_link`).
5. Counter unreachable, or `SECRETS_ENCRYPTION_KEY` missing: no email (reason `unavailable`).

The invite wording (`invite_company`, `invite_from` in the login's user metadata, read by
`supabase/templates/magic-link.html`) is removed right after the invite email is sent and again at
sign-in, so a later ordinary sign-in email never names an inviter or a company.

### Invitations must be accepted

Hosted, every membership created for someone else (admin invite, add member with a grant, CSV / xlsx
/ OCF import, agent `upsert_holder` / `import_grant`) starts as `company_members.status = 'invited'`.
The column defaults to `'invited'`; the company creator and self-host sign-ins write `'active'`, and
rows that existed before `20261209010000_invite_acceptance.sql` stayed `'active'`. While invited:

- RLS: `public.is_member` and `public.is_company_admin` require `status = 'active'`, and a person
  reads their own membership row only once active. Nothing of the company is readable through PostgREST.
- App: `membershipsOf` (lib/tenant.ts) returns active memberships only, so no context, no switcher,
  no dashboard, no API, no exports. Admins still see the person as Invited and can prepare grants.
- After sign-in, `/invitations` comes first: one card per invitation ("<company> invited you. Invited
  by <inviter email>. OpenCaptable does not check who runs a company: accept only if you know them.").
  Accept: `active` (audited). Decline (`public.decline_invitation`): the row is removed, or kept as
  `declined` when equity was already recorded for the person; the company cannot invite that address
  again for 30 days (`public.invite_declines`, a hash of company and address; the trigger
  `company_members_invite_guard` backs up every write path).

Names: company legal and short names and people's display names are refused when they contain a URL,
an email address or a domain-like token (`containsLinkOrEmail` in `lib/validation.ts`): "Names can't
contain links or email addresses."

Temporary inbox domains (`lib/disposable-email/`, refresh `node bin/refresh-disposable-domains.mjs`)
cannot create a company or get a sign-in link for an address without a login.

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
3. Auth → Multi-Factor: TOTP enabled (enroll and verify), and WebAuthn (passkeys) enabled
   (enroll and verify). Management API `PATCH /v1/projects/<ref>/config/auth`:
   `{"mfa_totp_enroll_enabled": true, "mfa_totp_verify_enabled": true,
   "mfa_web_authn_enroll_enabled": true, "mfa_web_authn_verify_enabled": true}`. The relying party
   is the app's own origin: the browser sends rpId `app.opencaptable.dev` and origin
   `https://app.opencaptable.dev` with each passkey challenge (supabase-js defaults), so a passkey
   works only on that host. Local stack: `[auth.mfa.web_authn]` in `supabase/config.toml`.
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
   `NEXT_PUBLIC_COMPANY_NAME="Open Cap Table"`, `CRON_SECRET` (`openssl rand -hex 32`, for the
   daily register staging expiry in `vercel.json`). Scope every secret to **Production** only:
   preview deployments must never reach production data (docs/privacy.md). Leave `ADMIN_EMAILS` and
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

## Field encryption (DATA_ENCRYPTION_KEY)

Rollout, backfill (`POST /api/ops/encrypt-existing` with `CRON_SECRET`) and checks:
[encryption.md](encryption.md) "Turning encryption on". Losing the key loses the data.

Local stack: after `supabase db reset`, Storage can answer 502 through the API gateway until
the gateway restarts (`docker restart supabase_kong_<project>`).

## Rotate the Supabase service-role key

Do this whenever the key may have leaked (a script, a log, a screenshot).

1. Supabase → Project Settings → API → roll the `service_role` secret.
2. Update `SUPABASE_SERVICE_ROLE_KEY` in Vercel (all environments) and in local `.env.local`.
3. Redeploy. Confirm admin writes still work and `/admin` → Activity loads.
4. Ensure no script or committed file contains the old (or new) key: they must read it from
   env only.

## MFA: the second factor, asked later

The rule (code: `onboardingAccess` in `lib/auth-redirect.ts`, `requireOnboardingOwner` in
`lib/admin-guard.ts`; tests: `lib/auth-redirect.test.ts`, `lib/onboarding-guard.test.ts`,
`tests/isolation/mfa-later.test.ts`):

- A second factor is a passkey (WebAuthn: Face ID, Touch ID, Windows Hello, a security key) or an
  authenticator app (TOTP). Phone factors do not count.
- An owner or admin of a company that requires MFA who has NEVER enrolled a verified second factor
  may, with an aal1 session (sign-in link only): create the company, open `/onboarding` and
  `/onboarding/import`, upload a spreadsheet, PDF or OCF package, see the preview and create drafts
  (pending `import_grant` changes), only from a file they just uploaded (a staging handle), and only
  while the company holds no applied cap-table data (no active grant, no `company_facts` row).
  Nothing is applied, no applied data is readable, nothing is visible to employees.
- Everything else needs aal2: applying or rejecting drafts, `/admin`, `/settings`, every
  `/api/admin/*` route, documents, invites, agent tokens, exports, webhooks, company facts, default
  vesting, recovery codes, and the company figures on the dashboard. A not-enrolled owner who opens
  one is sent to `/mfa?next=<where they were>`, which says "Add a second factor to apply your
  drafts and open the admin. It protects your cap table."
- An owner or admin who HAS a verified second factor but an aal1 session verifies it before every
  page, onboarding included (no exception), and the import routes answer 403 `mfa_required`.
- Flow: sign in → Step 1 of 3 your company → Step 2 of 3 import (drafts) → "N drafts ready. Add a
  second factor to review and apply them." → `/mfa?next=/admin` (Step 3 of 3: secure your account)
  → apply. The first verified factor of either kind shows the recovery codes.
- RLS is unchanged (admin reads need aal2). Drafts are written through `tenantDb` (service role)
  by the import routes, as before.

## Lost second factor (passkey or authenticator)

Owners and admins of a company that requires MFA verify a passkey or a 6-digit authenticator (TOTP)
code before any admin action. A lost device has three ways back, in this order.

**1. The person uses a recovery code (self-service).** Ten single-use codes are shown once when
they set up their first second factor. On `/mfa`, "Lost your passkey or authenticator? Use a
recovery code". The code removes every second factor of their login (passkeys and authenticator
apps), signs out their other sessions, writes an entry in Activity for each company where they are
owner or admin, and sends them to set up a new one, which shows a new set of codes (the old set
stops working). From a verified session, `/mfa` shows how many codes are left, "Regenerate recovery
codes", and "Add a passkey" when they have none. Attempts are limited to 5 per 15 minutes per login
and 10 per IP.

**2. Another owner resets it.** `/admin` → People → key icon next to the person → "Reset
authenticator". Needs an owner with a verified session (aal2). It removes the person's passkeys,
authenticators and recovery codes and signs them out everywhere; they set up a new second factor
when they next apply drafts or open the admin. Refused for yourself (use a recovery code) and for a
person who also belongs to a company you do not own (the second factor belongs to the login, so a
reset would weaken their access there too). No email is sent: tell the person yourself.

**3. Last resort: an operator.** For a sole owner with no recovery code left, or a person in
several companies. Verify identity first, every item:

- The request comes from the login email, and you reply to that address (never to a new one).
- A live video or phone call on a number you already had, not one given in the request.
- They answer facts only the company knows (company name, other owners or admins, a recent
  admin action visible in Activity). Never read cap-table figures to them.
- For a person in several companies, an owner of each company confirms, or none objects within
  48 hours after you told them.
- Write down who asked, who checked, how, and when, before you change anything.

Then, with production credentials in env only (never pasted in a file):

```bash
# 1. Find the login and its factors (Supabase SQL editor, read only)
select id, email from auth.users where email = '<email>';
select id, factor_type, status from auth.mfa_factors where user_id = '<user id>';
```
```js
// 2. Remove the factors with the admin API (node, service-role key from env)
const { createClient } = require("@supabase/supabase-js");
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const { data } = await db.auth.admin.mfa.listFactors({ userId: "<user id>" });
for (const f of data.factors) await db.auth.admin.mfa.deleteFactor({ id: f.id, userId: "<user id>" });
// 3. Void their recovery codes and sign them out everywhere
await db.rpc("mfa_replace_recovery_codes", { p_user: "<user id>", p_hashes: [] });
await db.rpc("mfa_revoke_sessions", { p_user: "<user id>" });
```
4. Add an audit entry in each company where they are owner or admin
   (`equity_audit_log`: actor `system:support:<your email>`, action `UPDATE`, entity
   `mfa_factors`, entity_id the user id, reason `Authenticator reset by support: <ticket>`).
5. Tell the person to sign in and set up a new second factor at `/mfa`, and save the new codes.

`RECOVERY_CODE_PEPPER` (or, when unset, `SECRETS_ENCRYPTION_KEY`) keys the code hashes. Changing
it voids every saved recovery code: announce it, people regenerate theirs from `/mfa`.

## Onboarding funnel

`public.onboarding_events` records where people stop between signup and a working second factor:
one row per step (`signed_in`, `company_created`, `onboarding_viewed`, `upload_ok` / `upload_error`,
`drafts_created`, `mfa_page_viewed`, `mfa_enroll_started`, `mfa_enroll_error` with the error,
`mfa_verified` with the factor type, `first_apply`), the company, the login id, a scrubbed detail
(300 characters at most) and the browser family ("Safari iOS 18"). No email, no figure. Service role
only (RLS on, no policy). The server records every step it sees; the browser reports the three
`/mfa` steps through `POST /api/onboarding/event` (session required, 60 per hour, step allowlist;
`mfa_verified` only counts at aal2). Errors on `/mfa` and `/onboarding` also go to `app_errors`.

Read it in the SQL editor (read only):

```sql
-- People per step per day (the view onboarding_funnel)
select * from onboarding_funnel where day > now() - interval '14 days' order by day desc, step;

-- Where each person of the last 7 days stopped: their furthest step and their last error
select user_id, company_id,
       array_agg(step order by at) as steps,
       max(at) as last_seen,
       (array_agg(detail order by at desc) filter (where not ok))[1] as last_error,
       (array_agg(user_agent order by at desc))[1] as browser
from onboarding_events
where at > now() - interval '7 days'
group by 1, 2 order by last_seen desc;
```

Unverified factors disappear on their own: Supabase Auth deletes every unverified factor (all logins)
a few minutes old whenever anyone enrolls a new one. "No factor at all" does not mean the person
never saw the QR code; `auth.audit_log_entries` keeps one `factor_in_progress` entry per enrollment:

```sql
select actor_id, count(*) filter (where payload->>'action' = 'factor_in_progress') as enrollments_started,
       min(created_at), max(created_at)
from auth.audit_log_entries where created_at > now() - interval '7 days' group by 1;
```

## Setup reminders

Founders who stop part way through setup get at most three short emails. The daily Vercel cron
`/api/cron/reminders` (15:00 UTC, `vercel.json`, `CRON_SECRET`) reads `reminder_candidates()`: owners
and admins (active members) of companies not set up yet, with step facts only (no cap-table value).
The rules live in `lib/reminders/select.ts` (tested):

| Step | Stuck when | For at least |
|---|---|---|
| `import` | company created, no real draft waiting, no grant | 24h after the company was created |
| `secure` | real drafts waiting, no verified second factor | 24h after the first draft |
| `apply` | second factor on, drafts not applied | 24h after drafts and factor |
| `invite` | grants applied, nobody invited | 72h after the first grant |

At most 3 per founder in total, 3 days apart, 2 for the same step; never a step already passed;
one email per founder per run (the company stuck the longest); `REMINDERS_MAX_PER_RUN` per run
(default 50). Never: holders, invitees, opted-out logins, companies set up
(`companies.setup_completed_at`, set once by `company_setup_state` when every step is done), self-host.
The fictional sample (`proposed_via = 'onboarding:sample'`) never counts as an import.

- **Dry run is the default.** Unless `REMINDERS_ENABLED` is exactly `true`, the cron sends nothing and
  returns who would be emailed (login ids and step). `?dryRun=1` forces a dry run.
- Sent emails are logged in `public.email_reminders` (who, company, step, Resend id; no address, no
  content). Opt-outs in `public.email_preferences`. Both service role only.
- Every email has a signed unsubscribe link (`/unsubscribe`, HMAC keyed from `SECRETS_ENCRYPTION_KEY`,
  no login) and `List-Unsubscribe` / `List-Unsubscribe-Post` (one-click, `/api/email/unsubscribe`,
  exempt from the CSRF check). Rotating `SECRETS_ENCRYPTION_KEY` voids old links.
- Preview the four emails: `node bin/preview-reminders.mjs /tmp/previews` (fictional data, sends nothing).

Turn it on (production):

1. `pnpm db:push` (migration `20261210120000_activation_reminders.sql`).
2. Deploy with the cron in `vercel.json`; check one run in the logs: `[cron reminders] {"mode":"dry_run",...}`.
   Call it by hand for the list: `curl -H "Authorization: Bearer $CRON_SECRET" https://app.opencaptable.dev/api/cron/reminders?dryRun=1`.
3. Set `REMINDER_REPLY_TO` if replies should reach someone, then `REMINDERS_ENABLED=true` (Production) and redeploy.
4. Stop: unset `REMINDERS_ENABLED` (or set `REMINDERS_MAX_PER_RUN=1` to slow it down).

Who was emailed:

```sql
select kind, count(*), max(sent_at) from email_reminders group by 1;
select count(*) from email_preferences where reminders_opt_out;
```

## Environment

Pull production env locally with `vercel env pull .env.local` (note: this can add a trailing
literal `\n` to `NEXT_PUBLIC_SUPABASE_URL`; strip it in scripts).

Required vs optional: `lib/env.ts` is the single list (the README table "Self-host: deploy your own"
follows it, `.env.local.example` explains each one). `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are checked once at startup
(`instrumentation.ts` logs the missing names) and on every request (middleware): when one is
missing, pages answer a 503 "Server not configured" page, API routes and `/api/health` a 503 JSON
`{ error: "Server not configured: missing ...", missing: [names] }`. Values are never shown.

## Self-host deploy

Step by step in the README, section "Self-host: deploy your own": Supabase project, `supabase
link`, `pnpm db:push`, Auth settings (Site URL, `https://<app>/api/auth/callback**`, the
`supabase/templates/magic-link.html` template for Magic Link and Confirm signup, SMTP, TOTP),
Vercel env, first admin, monitoring.

## Staged import files

An import upload (`/onboarding/import`) is kept as `<company_id>/staging/<sha256>.<ext>` in the
`equity-documents` bucket while the admin previews it. It is not a document: no row, nobody can
open it. Creating the drafts copies the bytes into a real document (folder `import_source`).

- Documents are never deleted. Nothing below touches them.
- `GET /api/cron/cleanup-staging` (Vercel Cron, daily at 04:30 UTC, `vercel.json`) deletes staged
  objects last written more than 30 days ago whose hash is no document of that company (the admin
  abandoned the preview, or rejected the drafts before any document was made). Code:
  `lib/staging-cleanup.server.ts`; `tenantDb().storage.removeStaged` refuses any path outside
  `<company>/staging/`.
- It needs `CRON_SECRET` (Vercel sends `Authorization: Bearer <CRON_SECRET>`). Unset: the route
  answers 503 and nothing is deleted. Wrong secret: 401.
- Run it by hand: `curl -H "Authorization: Bearer $CRON_SECRET" https://<app>/api/cron/cleanup-staging`
  → `{ ok, companies, deleted, failed }`.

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
  respond, 503 otherwise (with `missing: [names]` when a required variable is not set). Point any
  uptime checker at it every minute.

Read recent errors:

```sql
select fingerprint, count(*) as n, max(created_at) as last_seen, min(message) as message, min(path) as path
from public.app_errors
where created_at > now() - interval '7 days'
group by fingerprint
order by last_seen desc;
```
