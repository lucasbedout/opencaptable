# Privacy model

Rules: nobody sees another company's data. Inside a company, nobody sees another person's equity
unless they administer that company. Nothing confidential is reachable without a login.

## Who sees what

| Data | Holder (own company) | Owner / admin (own company, TOTP verified) | Agent token (its company) | Another company (any role, any token) | Public |
|---|---|---|---|---|---|
| Own grants and membership | yes | yes | yes | no | no |
| Colleagues' grants and memberships | no | yes | yes | no | no |
| Company facts (price, valuation, rounds) | yes, via the dashboard | yes | yes | no | no |
| Change log (everyone's before/after) | no | yes | yes | no | no |
| Documents linked to them | yes, own only | all of the company | yes | no | no |
| Unlinked documents (statuts, AG minutes, ...) | no | yes | yes | no | no |
| Documents linked to a shareholder account (register) | no, even their own account (see the next row for signed grants) | yes | yes | no | no |
| Signed document of their own register grant (linked by an admin as the grant's signed original) | yes, when the account is linked to their login | yes | yes | no | no |
| Own shareholder account (register) | yes, when linked to their login | yes | no | no | no |
| Other shareholder accounts (names, addresses, birth dates of holders and entities) | no | yes | no | no | no |
| Own register movements (operations they are party to, their own side only) | yes | yes | no | no | no |
| Other holders' register movements | no | yes | no | no | no |
| Own account statement (register, Excel/PDF) | yes, own account only, without descriptions or source references | any account | no | no | no |
| Register reports (cap table, registre des mouvements with holders' identities) | no | yes | no | no | no |
| Register evidence links (signers, signature references) and valuations | no | yes | no | no | no |
| Register import staging (encrypted payload copies, staged rows with holders' details) | no | yes | no | no | no |
| Security classes and pools (register) | yes | yes | no | no | no |
| Drafted changes (approval inbox, imports) | no | yes | read their status | no | no |
| Agent tokens | no | list (owners manage) | no | no | no |
| Company LLM key | no | provider and last 4 characters | no | no | no |
| Help center | yes (illustrative figures only) | yes | n/a | n/a | no (redirects to login) |

A person who belongs to two companies sees each one only while it is the active company, with the
role they have there. A company never sees what another company records about a shared person.

## Layers

1. **Database (RLS and grants).** Migration `20261206000000_multi_company.sql`:
   - every row of company data carries `company_id`; composite foreign keys make a link to another
     company's grant, person, fact or document impossible;
   - `anon` has no access to any table; `authenticated` can only SELECT, scoped by
     `is_member(company)` and `is_company_admin(company)`; nobody writes with a user session;
   - admin rights need an `aal2` (TOTP verified) session when the company requires MFA (all hosted
     companies);
   - token hashes, encrypted keys and rate-limit counters have no policy at all.
2. **Server.** Company data is only reachable through `tenantDb(companyId)`, which pins every query
   to one company. The raw service-role client is limited by ESLint to a few audited files. The
   active company comes from the session and is checked against memberships on every request;
   agents get their company from their token only.
3. **Pages.** `lib/supabase/middleware.ts` redirects `/help` and `/admin` to `/login` without a
   session. `/admin` also needs the admin role and, when required, a verified authenticator.
4. **Browser code.** Every JS file is public, even for pages behind login. No company figure lives
   in code; figures reach the browser only as props for logged-in members. Server-only modules
   start with `import "server-only"`.
5. **AI help chat.** Built at request time from the active company's facts, the same ones every
   member already sees on the dashboard. No individual holdings.
6. **Documents.** Private bucket, objects under `<company_id>/`, encrypted (layer 9). Storage reads
   follow the document rule; only the server writes. `/api/documents/<id>` looks the document up
   with the caller's own session (RLS decides), then streams the decrypted file.
7. **Agents.** Bearer tokens (hashed, scoped, revocable, one company each), approval mode by
   default, every write audited with its channel and approver. Imports are always drafts.
8. **Imports and AI.** Spreadsheets are parsed on our server without AI. For a PDF, only its text
   is sent to the model: the company's own provider (its key, encrypted at rest) or our default
   through Vercel AI Gateway. Every extracted value is a draft an admin checks and applies.

9. **Encryption against the operator.** Share counts, prices, facts, drafts, audit copies, document
   titles and files are encrypted in the app with a per-company key derived from
   `DATA_ENCRYPTION_KEY` (required when hosted). The database and Storage only hold ciphertext;
   identity (names, emails, roles) stays readable. See [encryption.md](encryption.md).

## Personal data in the register

The shareholder register (ADR-0007) holds personal data about people who often have no login:
- names, birth dates and places, nationality, addresses;
- for legal entities, their representatives;
- signers and signature references on evidence;
- signed documents.

This section sets out how it is protected and what an operator must decide. It does not decide
the legal questions: the operator, with counsel or their DPO, does.

### Encryption

- **In transit:** HTTPS between browser, app and Supabase (TLS).
- **At rest:** Supabase encrypts its disks and backups (provider-managed keys).
- **Against the operator:** every register value (identity, address, birth date, quantities,
  prices, ratios, descriptions, staged import records, evidence notes) is encrypted by the app with
  the company's key derived from `DATA_ENCRYPTION_KEY` ([encryption.md](encryption.md)). The
  Supabase dashboard, the SQL editor and a dump show ids, account numbers, kinds, dates and
  ciphertext. The import's staging copy is a Storage object encrypted the same way.
- **Staged import records** are deleted in the transaction that publishes them, when the batch is
  abandoned, or by the daily expiry.
- **Backups made with `bin/storage-backup.mjs`** hold the objects as stored (ciphertext); the
  database dump holds ciphertext too. Losing `DATA_ENCRYPTION_KEY` loses the register.

### Processors and regions (operator's choices)

| Processor | Role for register data | Region choice |
|---|---|---|
| Supabase | Database, Auth, Storage: all register data, logins, files | Chosen when the project is created, and fixed after. For French companies, pick an EU region (for example `eu-west-3`, Paris, or `eu-central-1`). |
| Vercel | Runs the app; register data passes through its functions; logs | Function region in project settings (or `regions` in `vercel.json`). Set it next to the database, for example `cdg1` (Paris). Not set in this repository: it is a deployment choice. |
| Email (SMTP sender configured in Supabase Auth) | Sign-in and invite emails: email address and company name only | Provider's region |
| AI providers (Vercel AI Gateway, or the company's own provider) | **None.** The register, its import and its reports never call a model: `lib/register/privacy.test.ts` checks that no register module imports one. A register import is sent by the company's own agent (its token, its client), which reads the source on the company's side. | n/a |

**International transfers.**
- Supabase and Vercel are US companies, even when data is stored in the EU. Support access and
  some sub-processors can be outside the EU.
- The operator signs each provider's DPA and checks the transfer basis it offers (standard
  contractual clauses, the provider's EU-US Data Privacy Framework status). They list both
  providers in the company's record of processing.
- Check these at signing time and at each renewal. This document does not claim their current
  status.

### Logs and preview deployments

- **Register routes log** a fixed label, the action name, an error's class name, or counts. They
  never log a cell, a name, an address, a file name or a document title.
  `lib/register/privacy.test.ts` fails if a log call in register code takes anything else.
- **PostgREST and Storage request logs** (Supabase) contain paths and ids, not names. Register
  queries filter by ids.
- **Preview deployments must never reach production data.**
  - In Vercel, scope `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_*`,
    `SECRETS_ENCRYPTION_KEY` and `CRON_SECRET` to **Production** only.
  - Give Preview a separate Supabase project with fictional data only, or no Supabase at all.
  - Crons run on production only.
- Screenshots, test fixtures, commits and PRs use fictional holders only (AGENTS.md).

### Requests from data subjects

| Request | How |
|---|---|
| Access (art. 15) | A holder with a login downloads their own statement (`/api/register/me/statement`, PDF or Excel). For anyone else, an admin downloads the account statement (Register → Reports) and the account's details (Register → Accounts). |
| Rectification (art. 16) | Admins edit an account's identity fields; every change is audited with before and after. A wrong **movement** is never edited: it is corrected by a linked correction operation, as the register requires. |
| Erasure (art. 17) | The register is kept under a legal obligation (Code de commerce), which art. 17(3)(b) covers. While that obligation runs, an account is archived, not erased; it stays in historical reports. Nothing in the app hard-deletes register data. |
| Restriction, objection | Archive the account and record the request in the change reason. |
| After the legal retention period | **Not automated.** The operator sets the period with counsel. The life of the company, plus the limitation periods after the last movement, is common practice; this repository does not assert a figure. Pseudonymizing an account then means overwriting its identity fields and the matching `equity_audit_log` rows, as a reviewed database migration run by maintainers. It also means archiving or replacing its documents. Keep quantities and operation numbers, so the register stays consistent. |

Import staging is not kept with the register:
- Encrypted copies expire after 14 days; staged rows are deleted when the batch is published or
  abandoned, else at the same expiry.
- A daily cron (`/api/cron/register-import-purge`, `vercel.json`, needs `CRON_SECRET`) removes
  them in every company.
- The original of a published import is kept as a document, under the retention above.

## How to check

- Isolation suite (local stack only): `pnpm test:isolation`. It signs in as holders and admins of
  two fictitious companies, uses an agent token of each, and tries to read, write, list and
  download the other company's tables, storage paths, API routes and MCP tools.
- Bundle scan after `pnpm build`: `grep -rlF "<a real figure>" .next/static` must return nothing.
- Hosted project rules: query `pg_policies` and `information_schema.role_table_grants` for `anon`
  and `authenticated`.

## Known gaps

- A login email is global: a person in two companies changes it themselves, not a company.
- The free AI cap counts calendar months (UTC).
- Register retention: no automated end-of-retention pseudonymization (see "Requests from data
  subjects").
- `lib/documents.server.ts` logs Supabase Storage error messages, which do not normally carry
  paths but are not filtered.
- Rate limits are per IP and per email; a determined attacker with many IPs can still request
  links (Supabase Auth applies its own limits on top).
