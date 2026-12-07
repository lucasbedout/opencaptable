# ADR-0006: One codebase, many companies (tenancy)

- Status: Accepted
- Date: 2026-12-06
- Amends: [ADR-0003](0003-agents-write-equity-to-db.md), [ADR-0004](0004-approval-inbox-and-documents.md)

## Context

Open Cap Table served one company per database (self-host). The same code must also run as a
free hosted service (`app.opencaptable.dev`) where any startup signs up, gets an isolated account,
connects AI agents over MCP and onboards by uploading its cap table. The owner's requirement is
simple and absolute: nobody can access the information of another company.

Two facts shape the design:

- A person can belong to several companies (an advisor holding BSA in two startups, a founder who
  also invests). Supabase Auth has one login per email.
- Most server code uses the service-role client, which bypasses Row Level Security. RLS alone
  would not protect anything those routes read.

## Decision

### Data model

- `companies` is the tenant. `company_members (company_id, user_id, role)` with role
  `owner | admin | holder` says who belongs where. The member row also holds the person's name
  and email **as that company records them**, plus the usual attribution columns.
- `profiles` stays global and holds identity only (id = auth user id, email). `profiles.role`
  and `profiles.document_id` are deprecated. A company never reads or changes what another
  company knows about a shared person: names live on the membership, and a login email can only be
  changed by a company when the person belongs to that company alone.
- Every tenant table carries `company_id uuid not null`: `allocations`, `company_facts`,
  `documents`, `document_links`, `pending_changes`, `agent_tokens`, `equity_audit_log`,
  `company_members`, `company_usage`, `company_secrets`. The audit trigger copies the row's
  company into each audit entry.
- **Composite foreign keys** make a cross-company reference impossible:
  `allocations (company_id, user_id) -> company_members`, and every `document_id`,
  `allocation_id`, `profile_id`, `company_fact_id` and `replaces_id` is referenced together with
  `company_id`. A trigger forbids changing `company_id` after insert. New documents must live
  under `<company_id>/` in Storage.
- A self-hosted database that already holds data is upgraded in place: the migration creates one
  default company, moves every row into it, turns admins into admins (the earliest one becomes
  owner) and everyone else into holders. MFA stays opt-in for upgraded installs.

### Enforcement, twice

1. **Postgres.** User sessions are read-only on every tenant table (writes go through the
   server). Read policies use two helpers, `is_member(company)` and `is_company_admin(company)`,
   both `SECURITY DEFINER`, `STABLE`, `search_path` pinned. `is_company_admin` also requires an
   `aal2` session when `companies.require_mfa` is set. A holder reads their own grants and
   membership only; admins read their company. Storage reads go through the same document rule;
   only the service role writes the bucket. Token hashes, encrypted keys and rate-limit counters
   have no policy at all.
2. **Server.** The raw service-role client can only be imported by a short, audited list of files
   (ESLint `no-restricted-imports`). Company data goes through `tenantDb(companyId)`
   (`lib/tenant-db.ts`), which appends `company_id = <id>` to every select, update and delete,
   stamps it on every insert (a different value throws) and keeps storage paths under the prefix.
   An id from another company simply matches nothing: the API answers 404.

### Where the company comes from

- **People:** the session. The `oct_company` cookie names the active company and is checked
  against the caller's memberships on every request (`lib/tenant.ts`). A cookie for a company the
  caller does not belong to is ignored.
- **Agents:** the token, and only the token. `agent_tokens.company_id` is read when the bearer
  token is verified; every tool then runs inside `runInTenant(companyId)`. Tools reject any
  argument their schema does not declare, so a company id cannot be smuggled in.

### Hosted vs self-host

`HOSTED_MODE=true` enables signup, company creation and per-company roles only. Without it the
install is one company and keeps the environment rules: `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` (who
joins on first sign-in) and `ADMIN_EMAILS` (who is admin). In hosted mode `ADMIN_EMAILS` and the
domain list are ignored.

### Accounts

Hosted signup is a magic link (or Google), then a company form: the creator becomes owner. Owners
and admins of a company with `require_mfa` (every hosted company) verify a TOTP code before any
admin action or document download; holders may enroll. Invites are by email. Magic links carry a
token hash verified server-side, so they open in any browser. Signup, links, invites, company
creation, uploads and token management are rate-limited in Postgres.

### Onboarding by upload

Spreadsheets are parsed on the server without AI. PDF grant letters are read locally to text, then
an LLM returns structured grants validated by a zod schema: the company's own key (encrypted at
rest, bound to the company) or the free default through Vercel AI Gateway, capped per company per
month. Every row becomes a draft (`import_grant`) in the approval inbox with the uploaded file as
its source, whatever the token's mode. Nothing reaches the cap table until an admin applies it.

## Consequences

- Every new table holding company data needs `company_id`, a membership-based read policy, and
  an entry in `TENANT_TABLES`. Every new route uses `requireCompany()` / `requireAdmin()` and
  `ctx.db`. The isolation suite (`pnpm test:isolation`) must grow with it.
- One email, one login: a person invited by two companies signs in once and switches company in
  the user menu.
- A company cannot rename or move a person's login if that person belongs elsewhere; the person
  does it.
- Self-host keeps working with the same env; the default company is named from env.
- Known limits: audit entries about a login email change are recorded per membership only; the
  free LLM cap is per calendar month (UTC); a scanned PDF without text cannot be read yet.
