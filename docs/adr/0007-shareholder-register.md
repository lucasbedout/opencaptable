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
2. **Movements** (`20261208100100_register_movements.sql`):
   - `register_operations`: kind (`issuance`, `transfer`, `conversion`, `split`, `exercise`,
     `cancellation`, `correction`), effective date, posting time, legal sequence number (gapless
     per company), source id, ratio and rounding, unit price, new nominal value (split), evidence
     document, approver, author and channel. `register_lines`: account, class, signed quantity,
     and for pool rights the pool and the effect (`grant`, `return`, `forfeit`, `exercise`).
   - `register_post()` is the only writer. It posts every side of one operation in one
     transaction, holding a per-company lock (`register_counters`) that serializes postings and
     keeps numbers gapless. It refuses: a transfer that does not balance per class; a conversion
     or exercise where a holder does not receive `round(quantity x ratio)` of the target class;
     an exercise into a class that is not the right's underlying; a class used before it exists, or
     credited after it is retired; a pool granting more than it has authorized; and above all **any
     balance that would be negative on any date**. The running balance is checked in (effective
     date, number) order, so a backdated entry cannot break history.
   - A split computes its own lines from the balances on its date. A correction reverses the
     original's lines (same pool effect), adds optional replacement lines, links the original
     (`corrects_operation_id`, one correction per operation) and by default takes effect on the
     original's date, so history on every date shows the corrected state. Its own number and
     posting time show when it was entered.
   - An exercise can be `pending` (commitment, proof not on file, as in ADR-0005). It has lines
     but no number and counts nowhere. `register_complete_exercise()` posts it once, under the
     same lock; a second completion fails. `register_withdraw_exercise()` withdraws it.
   - A source id makes a posting idempotent: a retry returns the existing operation.
   - Operations and lines are append-only (triggers refuse UPDATE and DELETE, the service role
     included). The only update is a pending exercise becoming posted or withdrawn.
   - Holdings, issued shares, fully diluted shares and pool figures are never stored. One pure
     function, `capTable()` in `lib/register/ledger.ts`, derives them on a date or just before or
     after an operation, for the admin screen, the holder card and the exports. Fully diluted =
     issued shares + outstanding rights at their class ratio + pool rights still available at
     their ratio. Rights whose share count is only fixed at conversion (BSA AIR) are listed apart
     as "undetermined" rather than guessed.
3. **Import** (`20261208100200_register_import.sql`, docs/register-import.md): an agent sends
   the register as JSON records (`check_register_import`, then `import_register`). The app knows
   no product's export format: reading Equify, Carta, a spreadsheet or minutes is the agent's job,
   so a new source needs no code. The payload is staged (encrypted copy, one row per record with
   its place in the payload), checked against a plan computed by `buildPlan()` (the same function
   for the dry run and for publishing), and published by `register_import_publish()` in one
   transaction through `register_post`, or not at all. Source ids make a second import of the same
   history a no-op; the same payload is refused while its batch is live; staging expires
   separately from the kept original.
4. **Reports and evidence** (`20261208100300_register_evidence.sql`, `lib/register/reports.ts`):
   - Three reports, each in Excel and PDF, built from the same `capTable()` figures as the
     screens: the dated cap table, an account statement, and the chronological *registre des
     mouvements de titres*. The register has one row per line, with:
     - operation number, effective and posting dates, and nature;
     - the holder's identity (birth and domicile, or legal form, registration and seat);
     - direction and quantity;
     - class and characteristics, and the nominal value on that date;
     - parity and rounding, unit price, correction links, the documents with their SHA-256, and
       the approver.
   - These are the entries articles R228-8 and R228-9 of the Code de commerce list for the
     register. Whether the export is enough for a given company is for its counsel to confirm.
   - `register_evidence` links a stored document to an operation, account, class, pool
     authorization or valuation. Each link has a role (signed original, signature evidence,
     minutes, supporting), the signature date, signers, method and reference.
   - On link, the server hashes the stored bytes again; they must equal the document's recorded
     SHA-256, which the link keeps.
   - A trigger refuses a record or document of another company, and any change to a link except
     its removal.
   - `verifyEvidence()` re-hashes every document the register relies on: evidence, operation
     documents, kept import originals. Run it after an import or a restore.
   - `register_valuations` holds dated prices per class. It is append-only: a correction replaces
     a row, once.
   - Holders download their own statement through their own session (RLS). It leaves out
     descriptions and source references, which can name a counterparty.
5. **Privacy and recovery** (docs/privacy.md "Personal data in the register", docs/recovery.md):
   - **Access:** register routes are invite-only. A signed-in person with no membership gets
     `no_company` everywhere. Admin routes need the second factor when the company requires it.
     Importing or creating an account never creates a login.
   - **Import staging:** it expires on its own schedule, through a daily cron
     (`/api/cron/register-import-purge`, `CRON_SECRET`). Kept originals are documents and do not
     expire with it.
   - **AI and logs:** no register module reaches an AI SDK, and register logs carry no values.
     Both are checked statically (`lib/register/privacy.test.ts`).
   - **Backup:** a backup is a data dump plus the buckets (`bin/storage-backup.mjs`, a SHA-256
     per object). Supabase's database backups do not hold Storage files.
   - **Restore drill:** `bin/restore-drill.sh` restores both into a wiped local stack. It then
     checks numbers, balances before and after each operation, counters, document hashes and
     who reads what.

Kinds come from the explicit alias table in `lib/instruments.ts`, the same one the grant importer
uses, so a label never becomes a different instrument by substring.

### Rules carried over from ADR-0003/0006

- Every table has `company_id`, composite foreign keys, the `company_id` immutability trigger, an
  entry in `TENANT_TABLES` and membership-based read policies. User sessions never write.
- Holders read their own account, the lines on it, and the operations those lines belong to.
  They do not see the counterparty's side of a transfer. Operation descriptions are visible to
  every party, so admins should not put other people's details in them.
- Members read the company's class and pool definitions, as
  they already read `company_facts`. Admins (aal2 when required) read everything in their company.
- Nothing is deleted: DELETE and TRUNCATE raise, pool authorizations are append-only, and every
  insert or update is written to `equity_audit_log` with actor, channel and approver.

## Consequences

- Existing installations are unaffected: the migration only adds tables. Grants, vesting, the
  dashboard and the grant importer work as before.
- Accounts hold personal data (names, birth dates, addresses). They follow the same access rules
  as memberships and are listed in docs/privacy.md.
- The audit log copies account rows before and after each change, like memberships today.

## Amendment: the register under field encryption (2026-12-08)

The hosted app encrypts cap-table data against the database operator
([encryption.md](../encryption.md)). For the register:

1. **Rules in the app.** Every value column is encrypted (AAD `table.column.id`, app ids); only ids,
   company, account / line / operation numbers, kinds, dates, status, `pool_effect`, FKs and
   authors stay readable. `register_post` and its checks are replaced by `validatePosting`
   (`lib/register/validate.ts`): every rule above, in memory, once per posting or once for a whole
   import (O(n log n)). Thin SQL writers lock `register_counters`, check `ledger_version`
   (conflict: re-read, re-validate, retry up to 3 times), number, insert, bump the version. Value
   CHECKs moved to zod. Unique values use blind indexes (`*_key`).
2. **Source of truth.** Once a company has a posted operation, pool size, pool usage and fully
   diluted come from the register (Company tab, agent tools), labelled so; entered facts are a
   fallback and a mismatch is a warning. A register line may be linked to a grant
   (`register_grant_links`, never automatic); the admin sees grants with no issuance and BSPCE /
   BSA issuances with no grant.
3. **Terms.** An exercise uses the right's terms in force on its date; another ratio needs
   `adjustment` and a reason. A split of an underlying class writes new dated terms for its rights
   (`security_class_terms`: ratio x split ratio, price / split ratio), as L228-98 and following
   require. As a result the acceptance scenario's fully diluted count is 270, not 250 (the 2:1
   split doubles what each pool BSPCE gives).
4. **Re-import.** A known source id with different content is a conflict with field-level
   differences: keep, or correct (a correction operation, an account update, or a reversed and
   re-added authorization) with a reason. Identical records stay "already".
5. **Staging.** Staged records are encrypted and deleted when the batch is published (same
   transaction) or abandoned; expiry runs daily; purge errors are checked and logged by code.
6. **Dates.** Every posted operation has an `inscription_date` (written in the account; ownership
   passes then, L228-1; today for a live operation, the source's date for an import, else the
   effective date flagged `inscription_date_inferred`) and an `effective_date`. Effective may not
   be later than inscription; a live backdated entry needs a reason. Holdings on a date use the
   inscription date unless `basis=effective`; reports show both dates. History is checked for
   negative positions in both orders.
7. **Holder privacy.** Column grants: a session reads only number, kind, status, dates, quantity
   and class name (and its own account's number, kind and name). Descriptions, prices, ratios,
   source ids and approvers are not readable by holders.
8. **Errors.** SQL errors carry codes (`OC001`, `OC403`, `OC404`, `OC409`, `OC400`) and generic
   messages; `last_error` stores a code; details are built by the app for the admin who asked.
9. **Pagination.** `/api/register/me` and the admin operations list are paged; every other read
   goes page by page past 1,000 rows.
