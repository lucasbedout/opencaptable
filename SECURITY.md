# Security

OpenCaptable holds cap tables: who owns what in a company. We treat every report seriously.

## Report a vulnerability

Report privately through GitHub: **[Report a vulnerability](https://github.com/themobilefirstco/opencaptable/security/advisories/new)**.
Please do not open a public issue for a security problem.

Include what you found, how to reproduce it, and the impact you expect. We answer within 3 business
days, keep you posted until it is fixed, and credit you in the advisory unless you prefer not.

In scope: this repository and the hosted app at app.opencaptable.dev. Please test only with your
own accounts and companies, never access other people's data, and do not run load or spam tests.

## How the app protects data

- Every table is isolated per company in Postgres itself (row-level security). The isolation suite in
  `tests/isolation` tries to read and write across companies and employees on every table, route,
  MCP tool and storage path. Run it with `pnpm test:isolation` (see docs/runbook.md).
- Owners and admins must use an authenticator app (TOTP), with single-use recovery codes.
- AI agents use per-company tokens (read, or read and write); their writes are drafts an admin
  applies. Every change goes to an append-only audit log.
- Hosted version: any direct login to the production database outside the app emails the founder
  (`supabase/migrations/20261208020000_db_access_alerts.sql`).

## Self-host

If you do not want to trust any operator, run OpenCaptable on your own Vercel and Supabase:
see the README section "Self-host: deploy your own".
