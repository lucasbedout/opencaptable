# Architecture

How Open Cap Table fits together, and — most importantly — **where the source of
truth is** for each kind of data. Read this before changing data flow.

## Stack

Next.js 16 (App Router, React 19, Turbopack) on Vercel · Supabase (Postgres + Auth) · Tailwind 4
· TypeScript strict · pnpm.

## Request flow

```
Browser
  │
  ▼
middleware.ts → lib/supabase/middleware.ts   session refresh + CSRF origin allow-list
  │
  ├─ Server Components (app/**/page.tsx)      auth gate via getUserWithProfile()
  │
  ├─ Client Components ("use client")         fetch() the API routes below
  │
  ▼
API routes (app/api/**)
  ├─ createClient()       RLS-scoped to the logged-in user   → reads
  └─ createAdminClient()  service-role, BYPASSES RLS          → admin writes
        │
        ▼
Supabase Postgres  ── profiles, allocations (Row Level Security enforced)
```

Auth is Supabase magic-link, restricted to the domains in `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` or invite-only (`lib/auth-config.ts`).
`/api/auth/callback` verifies the link and provisions the `profiles` row (via service role).

## Source of truth — read this table before adding a data source

| Data | Source of truth | Notes |
|---|---|---|
| An employee's grants (shares, type, strike, dates, exercise, lapse, pending exercise) | **Supabase `allocations`** | Read via `/api/allocations` (RLS: own rows). Writes are admin-only. Pending exercise is a commitment, not an exercise or a lapse ([ADR-0005](adr/0005-pending-exercise.md)). |
| Members / roles | **Supabase `profiles`** | `role ∈ {user, admin}`. Role changes via service role only. |
| Company config: valuation, share price, vesting schedule, strike tiers, rounds | **Supabase `company_facts`** | Written by agents (ADR-0003/0004). Missing keys fall back to neutral zeros (`lib/default-facts.ts`). |
| Signed documents | **Storage bucket `equity-documents`** + `documents` / `document_links` | Private. Linked to grants, holders or facts (ADR-0004). |
| Agent proposals | **Supabase `pending_changes`** | Approval inbox. Nothing applies until an admin does. |
| Deployment identity (company name, logo, domains, admins, currency) | **Environment variables** | `lib/app-config.ts`, documented in `.env.local.example`. |

## The two Supabase clients

- `lib/supabase/server.ts` `createClient()` — RLS-scoped. Use for reads and anything that
  should respect the logged-in user's permissions.
- `lib/supabase/admin.ts` `createAdminClient()` — **service role, bypasses RLS.** Use only in
  server routes after an explicit admin check. This is powerful; never expose it to the client.

## Security model (RLS)

- SELECT: a user sees their own `profiles`/`allocations` row; admins see all — via the
  `SECURITY DEFINER` function `public.is_admin()` (avoids policy recursion).
- UPDATE `profiles`: a user may update their own row but **not** `role`/`id`.
- INSERT `profiles`: self-insert forced to `role = 'user'`; admin provisioning uses service role.
- Allocations INSERT/UPDATE/DELETE: **admin only**.

See `supabase/migrations/20261205000000_baseline.sql` (all policies) and docs/privacy.md.

## Equity math (the important, bug-prone part)

`lib/calculations.ts` is the single home for equity math and is unit-tested
(`lib/calculations.test.ts`):

- `getStrikePrice(grantDate)` — the ONLY place the 409A cutoff lives.
- `calculateVestedPercentage(monthsEmployed)` — 12-month cliff at 10%, then 20/30/40% across
  years 2-4, 48 months total.
- `calculateEquity(...)` — aggregates grants; `exerciseCost = shares × (strike + BSA_SUBSCRIPTION_PRICE)`.

No company figure lives in code. Figures come from `company_facts` and reach the browser only as
props for logged-in users. See [privacy.md](privacy.md).

## Known structural debt (tracked for later phases)

- `app/admin/admin-client.tsx` still holds the People & grants tab (~1k lines); the other tabs
  live in `components/admin/*`.
- `database.types.ts` is generated, then narrowed by hand for CHECK-constrained columns
  (see its header).
