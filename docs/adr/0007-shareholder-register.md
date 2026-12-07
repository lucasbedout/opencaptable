# ADR-0007: French shareholder register (registre des mouvements de titres)

- Status: Proposed
- Date: 2026-12-07

## Context

Open Cap Table records employee grants (`allocations`) and company figures (`company_facts`). A
French SAS also keeps a legal register of securities: an account per holder and a chronological
journal of every movement (issue, transfer, conversion, split, exercise), numbered in order,
from which ownership on any date can be rebuilt (Code de commerce R228-8 and R228-9). Companies
migrating from Equify need that history, not only today's totals, and must be able to record the
next transaction in Open Cap Table once they migrate.

The grant model cannot hold it. Holders there are portal logins, but a register also lists
investors and legal entities with no login. It has three grant types, while a register has
ordinary shares, ABSA shares with attached warrants, BSA AIR, BSPCE and pools. It stores current
totals, so it has no dated history.

## Decision

A register, separate from the grant tables and added in steps:

1. **Accounts and securities** (`20261208100000_register_accounts_securities.sql`):
   - `shareholder_accounts`: an individual or a legal entity, numbered per company. Email and
     `user_id` are optional. `user_id` links the account to an existing member of the same company
     (composite key) so that member can read it. Creating or importing an account never creates a
     login and never sends an email.
   - `security_classes`: dated classes (`created_on`, `retired_on`) of shares (`ordinary_share`,
     `preference_share`, `absa_share`) and rights (`bsa`, `bsa_air`, `bspce`, `stock_option`,
     `free_share`). A right names its underlying share class and exercise ratio. A BSA AIR may leave
     the ratio to each conversion. An ABSA's warrants are a `bsa` class with `attached_to_class_id`.
     A retired class is never removed, so historical reports keep it.
   - `share_pools` and `pool_authorizations`: a pool of rights with its dated authorizations,
     append-only. A reduction is a negative row.
2. **Movements** (next step): numbered operations with balanced lines, posted in one database
   transaction. Holdings, issued and fully diluted totals derive from them on any date.
3. **Import, reports, evidence and recovery**: later steps, described in their own sections.

Kinds come from the explicit alias table in `lib/instruments.ts`, the same one the grant importer
uses, so a label never becomes a different instrument by substring.

### Rules carried over from ADR-0003/0006

- Every table has `company_id`, composite foreign keys, the `company_id` immutability trigger, an
  entry in `TENANT_TABLES` and membership-based read policies. User sessions never write.
- Holders read their own account only. Members read the company's class and pool definitions, as
  they already read `company_facts`. Admins (aal2 when required) read everything in their company.
- Nothing is deleted: DELETE and TRUNCATE raise, pool authorizations are append-only, and every
  insert or update is written to `equity_audit_log` with actor, channel and approver.

## Consequences

- Existing installations are unaffected: the migration only adds tables. Grants, vesting, the
  dashboard and the grant importer work as before.
- Accounts hold personal data (names, birth dates, addresses). They follow the same access rules
  as memberships and are listed in docs/privacy.md.
- The audit log copies account rows before and after each change, like memberships today.
