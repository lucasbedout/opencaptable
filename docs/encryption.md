# Encryption of cap-table data

The person who runs the database (Supabase dashboard, SQL editor, a dump, the Storage browser)
must never be able to read a cap table. So the app encrypts cap-table values before they reach
Postgres and Storage, with a key the database never sees.

The operator can still see who the users are: emails, names, company names, roles, sign-up dates.
That is the rule. What they cannot see is listed below.

## What is encrypted

| Table / place | Encrypted | Stays readable |
|---|---|---|
| `allocations` | `shares`, `strike_price`, `subscription_price`, `exercised_shares`, `exercise_price`, `lapsed_shares`, `pending_exercise_shares`, `pending_exercise_note`, `change_reason`, `source_document` | ids, holder, equity type, status, dates, vesting terms, grant reference |
| `company_facts` | `value` (every fact: share price, FMV, valuation, fully diluted, pool, rounds, scenarios, strike tiers, default vesting), `note`, `source_document` | key, effective date, author |
| `pending_changes` (drafts) | `args` (including AI and spreadsheet import rows), `summary`, `preview` (before / after), `result`, `reason`, `decision_note`, `source_document` | tool name, status, who proposed / decided, dates, target id |
| `equity_audit_log` | the audit trigger copies whole rows, so `before` / `after` hold the same ciphertexts as the source row; `reason` and `source_document` too | actor, action, entity, dates |
| `documents` | `title`, `file_name`, `note` | folder, size, MIME type, sha256 of the plaintext, dates |
| Storage `equity-documents` | every object: document files, agent uploads waiting for approval, staged import files | object path (built from ids only) |
| Share register (ADR-0007): `shareholder_accounts` | the holder's whole identity (`display_name`, names, birth date and place, nationality, legal name and form, registration number, representative, address, email), `source_id`, `note`, `change_reason`, `source_document` | id, account number, kind, linked `user_id`, dates |
| `security_classes`, `security_class_terms` | `code`, `name`, `nominal_value`, exercise ratio and price (and their dated versions), `characteristics`, `source_id`, reasons | id, kind, category, currency, underlying class, dates |
| `share_pools`, `pool_authorizations` | `name`, `quantity`, `resolution`, `source_id`, reasons | ids, pool, return rule, dates |
| `register_operations`, `register_lines` | `quantity`, ratio, `rounding`, `unit_price`, `nominal_value_after`, `description`, `source_id`, reasons, sources | ids, operation number, kind, status, effective and inscription dates, `adjustment` flag, `pool_effect`, FKs, approver and author |
| `register_import_batches`, `_files`, `_rows` | label, decisions, sheets summary, file name, every staged record and its problems (`data`, `issues`, `source_id`); staged rows are deleted when the batch is published or abandoned, and by the daily expiry | status, dates, hashes, sizes, payload section and position; `last_error` holds a code only |
| `register_evidence`, `register_valuations`, `register_grant_links` | signers, signature reference, note, price, basis, reasons | roles, methods, dates, hashes, FKs |
| `register_grant_vesting` | reason, source document | vesting start and end dates, cliff and total months, FKs |
| `webhook_deliveries.payload` | a grant's share count, a document's title, a draft's summary (copied encrypted by the trigger; the app writes the human summary right before sending) | event type, ids, dates |

Not encrypted: identity (`profiles`, `company_members`: names, emails, roles), `companies`,
`agent_tokens` (hashed), `company_secrets` and webhook secrets (already encrypted with
`SECRETS_ENCRYPTION_KEY`), `app_errors` (error messages and stacks, no values by design), the
number of rows per company, NULL versus set, and the length of a ciphertext (a long title has a
long ciphertext).

Help center, education pages, public pages and the knowledge base are not affected.

## How

- **Key.** `DATA_ENCRYPTION_KEY`: 32 random bytes, base64 (`openssl rand -base64 32`). Server only.
- **Per company.** `HKDF-SHA256(master, salt = company_id, info = "opencaptable-data-v1")`.
- **Values.** AES-256-GCM, random 12-byte IV. AAD = `<table>.<column>.<row id>`: a ciphertext
  copied to another row, column or company does not decrypt. Stored as
  `enc:v1:<base64 iv>.<base64 tag>.<base64 ciphertext>`. Numbers and JSON are serialized first.
  Numeric columns of `allocations` are `text` in the database; jsonb columns keep their type and
  hold a JSON string.
- **Files.** Same company key, AAD = `storage.<bucket>.<path>`, bytes `OCTENC1\0 | iv | tag | ciphertext`.
- **One place.** `lib/field-codec.server.ts` holds the map of encrypted columns.
  `tenantDb(companyId)` (`lib/tenant-db.ts`), the only door to company data, encrypts on insert
  and update and decrypts on select; `codecFrom(client, companyId)` does the same for the reads
  made with a user's own session (a holder's grants and documents). `tenantDb.storage` encrypts on
  upload and decrypts on download. Crypto: `lib/field-crypto.server.ts`.
- **Rules that follow.**
  - An update of an encrypted column must filter on one row id (`.eq("id", ...)`): the codec
    refuses anything else. Multi-row updates loop over the ids.
  - No SQL filter, sort or sum on an encrypted column. The app filters in memory after decryption
    (a company has at most a few thousand rows). The CHECK constraints that inspected these values
    are gone; the same bounds live in `lib/validation.ts`, used by every write path.
  - New rows get their id from the app (the AAD needs it).
  - A value that must be unique or looked up (a class code, a pool name, a source id) also gets a
    blind index: `*_key` = HMAC-SHA256 with a key derived from the company key
    (`BLIND_INDEXES` in the codec). The database enforces uniqueness on it; the app filters on it.
    Equal values of one company have equal indexes (that much is visible); nothing else is.
  - The share register's rules (no negative position on any date, pool coverage, ratios, split
    and correction lines) cannot run in SQL on ciphertext. They run in the app
    (`lib/register/validate.ts`) against the ledger read at version N; the SQL writers
    (`register_post_operation`, `register_complete_exercise`, `register_withdraw_exercise`,
    `register_add_authorization`, `register_set_class_retired`, `register_import_publish`) lock
    the company's `register_counters` row, refuse the write if the version moved (`OC001`: the
    app reads, validates and writes again, 3 times at most), number, insert and bump the version.
    Register tables refuse inserts made outside these writers.
  - Files are never served by a raw Storage signed URL (it would serve ciphertext).
    `/api/documents/<id>` checks access with the caller's session (RLS, `can_read_document`) and
    streams the decrypted file. MCP `get_document` returns a 2-minute app link
    (`/api/documents/<id>/download?c=&t=`, HMAC over company, document and expiry).
  - A browser upload still goes straight to Storage with a signed upload URL; `finalize`
    encrypts the object in place before the document row exists. The plaintext sits in Storage
    for the seconds between the two calls.
  - Reading a value that is not `enc:v1:` returns it as is (rows written before encryption, or a
    self-host without a key) and logs once.

## Hosted and self-host

- **Hosted (`HOSTED_MODE=true`).** The key is required. Without it every route answers 503
  "Server not configured: missing DATA_ENCRYPTION_KEY" (`lib/env.ts`), and the codec refuses to
  write plaintext anyway.
- **Self-host.** Optional. Unset: values and files are stored in plaintext as before (the company
  runs its own database, so it is its own operator), and the server logs it once at startup. Set
  it, then run the backfill below to encrypt what is already there.

**Losing the key loses the data.** Nothing can decrypt it. Keep a copy outside the app (hosted:
a GitHub Actions secret). Never rotate it by replacing the value: there is no re-encryption tool
yet.

## Turning encryption on (existing data)

1. Generate the key: `openssl rand -base64 32`. Store it where it will not be lost (hosted: Vercel
   **Sensitive** variable `DATA_ENCRYPTION_KEY` for every environment that uses the production database, plus a GitHub Actions
   secret of the same name as the backup). Nobody needs to read it again.
2. Apply the migration `20261208010000_field_encryption.sql` (`pnpm db:push`). It changes column
   types and keeps every existing value as text: the current app keeps working.
3. Deploy the app with the key.
4. Encrypt what was written before:
   ```bash
   curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<app>/api/ops/encrypt-existing
   # one company: .../api/ops/encrypt-existing?company=<uuid>
   ```
   It goes company by company, skips values and files already encrypted, overwrites files in
   place (never deletes), and writes no audit row, webhook event or new `updated_at`. It answers
   counts only. Safe to run twice and to resume after a crash. A second run must report no rows and
   only skipped files.
5. Verify in the SQL editor: `select shares, strike_price from allocations limit 5;`,
   `select value from company_facts limit 5;`, `select title from documents limit 5;` all start
   with `enc:v1:`; a file downloaded from the Storage browser starts with `OCTENC1`. In the app,
   the figures are the same as before.

## Proof

- `lib/field-encryption.test.ts`: round trips, AAD binding (another row, column or company fails),
  tampering, plaintext passthrough, HKDF vectors (RFC 5869 and a fixed company key), file bytes,
  webhook rendering, the backfill transforms, and the hook on a real PostgREST builder.
- `tests/isolation/encryption.test.ts` (local stack, app with the key): after normal writes
  through the admin routes and MCP tools, the service-role client finds only `enc:v1` values in
  allocations, company_facts, pending_changes, equity_audit_log, documents and the webhook outbox,
  none of the fixture figures, and only encrypted files in Storage; the app reads every figure back
  and downloads are byte-identical.
