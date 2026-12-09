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
- Owners and admins must use a second factor: a passkey (Face ID, Touch ID, Windows Hello, a security
  key) or an authenticator app (TOTP), with single-use recovery codes. The second factor is asked
  after the first import, not at signup: an owner or admin who has never enrolled one may, with a
  sign-in link only, create the company, upload a spreadsheet, PDF or OCF package, see the preview and
  create drafts, and nothing else, and only while the company holds no applied data (no active grant,
  no company fact). Nothing is applied, no applied cap-table data is readable and nothing is visible
  to employees. Applying or rejecting drafts, the admin and every `/api/admin/*` route, documents,
  invites, agent tokens, exports, webhooks, company facts, default vesting and the company figures on
  the dashboard need a session verified with the second factor (Supabase `aal2`). Once an owner or
  admin has a second factor, every page asks for it, onboarding included. One guard holds the
  exception, `requireOnboardingOwner` in `lib/admin-guard.ts`, used only by `/api/onboarding/upload`
  and `/api/onboarding/import`; `tests/isolation/mfa-later.test.ts` proves it.
- AI agents use per-company tokens (read, or read and write); their writes are drafts an admin
  applies. Every change goes to an append-only audit log.
- Hosted version: any direct login to the production database outside the app emails the founder
  (`supabase/migrations/20261208020000_db_access_alerts.sql`).

## Self-host

If you do not want to trust any operator, run OpenCaptable on your own Vercel and Supabase:
see the README section "Self-host: deploy your own".
