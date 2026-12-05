# Privacy model

Rule: nobody sees another person's equity, and nothing confidential is reachable without a login.

## Who sees what

| Data | Employee (logged in) | Admin | Agent token | Public |
|---|---|---|---|---|
| Own grants and profile | yes | yes | yes | no |
| Other people's grants and profiles | no (RLS) | yes | yes | no |
| Company facts (price, valuation, rounds) | yes, via the dashboard | yes | yes | no |
| Change log (everyone's before/after) | no | yes | yes | no |
| Documents linked to them (grant letter, plan rules) | yes, own only (RLS) | all | yes | no |
| Unlinked documents (statuts, AG minutes, ...) | no | yes | yes | no |
| Drafted changes (approval inbox) | no | yes | read their status | no |
| Help center | yes (illustrative figures only) | yes | n/a | no (redirects to login) |

## Layers

1. **Database (RLS and grants).** Migration `20261203130000_privacy_lockdown.sql`:
   - the `anon` role has no access to any equity table;
   - logged-in users can only read: their own `allocations` and `profiles`, plus `company_facts`;
   - nobody can write profiles with a user session, which blocks the email-swap trick (rename your
     profile to a new hire's email and receive their grants);
   - the revops `report_content` / `report_comments` tables (same Supabase project) are closed to
     the public keys; revops-dashboard uses its service key.
2. **Pages.** `lib/supabase/middleware.ts` redirects `/help` and `/admin` to `/login` without a
   session. `/dashboard` requires login, including the old `?shares=&granted=` shared view.
3. **Browser code.** Every JS file is public, even for pages behind login. No company figure
   lives in code at all; figures come from the database and reach the browser only as props for
   logged-in users. Server-only modules start with `import "server-only"`.
4. **AI help chat.** `lib/chat-context.server.ts` builds its context at request time from what
   every employee already sees on the dashboard. No individual holdings.
5. **Documents.** Private bucket with no storage policies: only the server reads it.
   `/api/documents/<id>` looks the document up with the caller's own session, so RLS
   (`can_read_document`) decides; then the server signs a 2-minute URL. A holder's dashboard lists
   only documents linked to their own grants or profile, even for admins.
6. **Agents.** Bearer tokens (hashed, scoped, revocable), approval mode by default, service role
   server-side, every write audited with its channel and approver.

## How to check

- Bundle scan after `pnpm build`:
  `grep -rlF "<a real figure>" .next/static` must return nothing.
- RLS and documents: the local end-to-end test (Acme seed, see runbook "Local stack"): anon reads
  nothing; an employee cannot open another holder's document, list the bucket, read the inbox,
  the activity log or the agents; an admin's own dashboard lists only their own documents.
- Prod rules: query `pg_policies` and `information_schema.role_table_grants` for `anon` and
  `authenticated`.

## Known gaps

- `comments` (Board Preread, empty) is readable by any logged-in user of the shared project.
- Logins from Board Preread and the equity app share one `auth.users`; equity RLS still limits
  each to their own rows.
