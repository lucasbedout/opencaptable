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
| Own shareholder account (register) | yes, when linked to their login | yes | no | no | no |
| Other shareholder accounts (names, addresses, birth dates of holders and entities) | no | yes | no | no | no |
| Own register movements (operations they are party to, their own side only) | yes | yes | no | no | no |
| Other holders' register movements | no | yes | no | no | no |
| Own account statement (register, Excel/PDF) | yes, own account only, without descriptions or source references | any account | no | no | no |
| Register reports (cap table, registre des mouvements with holders' identities) | no | yes | no | no | no |
| Register evidence links (signers, signature references) and valuations | no | yes | no | no | no |
| Register import staging (encrypted file copies, staged rows with holders' details) | no | yes | no | no | no |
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
- Rate limits are per IP and per email; a determined attacker with many IPs can still request
  links (Supabase Auth applies its own limits on top).
