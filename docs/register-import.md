# Importing a shareholder register

A register (holders, classes, pools and every movement) is imported **by an agent**, through the
agent API: `check_register_import` (a dry run) then `import_register`. See ADR-0007 step 3 and
docs/agents-mcp.md "Migrating a shareholder register". The code is in `lib/register/import/`
and `lib/agent/register-tools.ts`.

The app has no import screen and knows no product's export format. Migrating from Equify,
Carta, a spreadsheet or signed minutes is the same job: the agent reads the source, writes one
record per holder, class, pool and movement with the fields of `fields.ts`, and sends them as
JSON. Adding a new source therefore needs no code.

## The payload

```json
{
  "source": "demo",
  "label": "Export of 2024-12-31 (fictional)",
  "as_of": "2024-12-31",
  "accounts":  [{ "source_id": "H-001", "kind": "individual", "first_name": "Ana", "last_name": "Fictive" }],
  "classes":   [{ "code": "AO", "name": "Actions ordinaires", "instrument": "ordinary_share", "nominal_value": 1, "created_on": "2024-01-01" }],
  "pools":     [],
  "movements": [{ "source_id": "MV-1", "effective_date": "2024-02-01", "type": "issuance", "to": "H-001", "class": "AO", "quantity": 100, "document": "PV AGE (fictif)" }],
  "cap_table": [{ "holder": "H-001", "class": "AO", "quantity": 100 }],
  "decisions": {}
}
```

- `source` namespaces the ids: `demo` + `H-001` is stored as `demo:holder:H-001`. The same id
  from the same source is the same record, so importing again adds nothing, and a later export
  adds only what is new. Records without an id get one derived from their content.
- Both sides of a movement go on one record: `from` / `to` for a transfer, `class` / `to_class`
  and `quantity` / `to_quantity` for a conversion or an exercise. Movements refer to holders by
  `source_id` (or name), and to classes by `code`. Holders and classes already in the register
  can be referred to without sending them again.
- `cap_table` is optional: the source's own figures on `as_of`, compared with the register the
  import would produce.
- Up to 20 000 records per call. Unknown fields are refused, with the record at fault
  (`accounts[0]: unknown field ...`).

## What happens

1. **Check** (`check_register_import`, read scope). Each record becomes one staged row in memory
   (`sheet` = its role, `row` = its position) and goes through the same normalizer and
   `buildPlan()` as a publish. Nothing is written. The answer lists what would be created, what
   is already in the register (same source id), the register after (issued, fully diluted, share
   capital, classes and pools), the differences with `cap_table`, and every problem with its
   `key`, its records (`movements[3]`) and its options:

   | Problem | Decision (`decisions[key]`) |
   |---|---|
   | Ambiguous account (same name as another holder in the payload or the register) | `create` a new account, or `use` an existing one |
   | Unknown holder in a movement or the cap table | `use` the account it is |
   | Unknown or ambiguous instrument | `kind` (an instrument kind), or `use` an existing class |
   | Class code already in the register with another kind | `use` the existing class |
   | Incomplete or invalid record, or a movement that would leave a holder negative on its date | `exclude` it (then fix the record and import again) |
   | Differences with the source's cap table, by holder, class and pool | `accept`, with a reason |

   Fixing the records is usually better than deciding: the agent checks again until `ready`.
2. **Import** (`import_register`, write scope, `reason` required). Refused while a problem is
   open. In approval mode it becomes one pending change, and an admin applies it under Drafted
   changes; in live mode it runs at once. It then:
   - stages the payload: an encrypted copy in the private `register-import-staging` bucket
     (encrypted with the company's data key, `DATA_ENCRYPTION_KEY`, like every document), and one
     encrypted row per record. The same payload (same SHA-256, decisions aside) is refused while its batch is live;
   - validates the whole plan in memory with the register's rules (`validatePostings`), encrypts
     every value, and publishes with `register_import_publish()`: accounts, classes, pools,
     authorizations, every movement and its lines, numbered in order, in **one database
     transaction**, at the register version it validated against (if another posting landed
     meanwhile it validates again, 3 times at most). The staged rows are deleted in the same
     transaction. If anything fails, nothing is written, and an error code stays on the batch.
   - a record whose source id is already in the register is compared field by field: identical
     records are "already"; a different one is a **conflict** (`conflict:<source id>`) with the
     differences, decided `{"action":"keep"}` or `{"action":"correct","reason":"..."}` (a
     correction operation, an account update, or a corrected authorization).
   - `inscription_date` on a movement is when it was written in the account; without it, the
     movement's date is used and flagged. A retry or a concurrent call gets the first
     result. Each operation keeps the source's number and its place in the payload in
     `source_document` (`demo no. 1 · register-import.json › movements[0] · document: ...`);
   - keeps the payload as an admin-only `import_source` document (`register-import.json`),
     after checking its hash against the staged copy.
3. **Expiry.** After `staging_expires_at` (14 days), `purge_expired` removes the encrypted copy
   and empties the staged rows; the references stay. A batch still staged then is abandoned.
   Kept originals are documents and are not affected.

After an import (and after any restore), **Verify document hashes** under Evidence re-hashes the
kept originals and every other document the register relies on.

The app calls no model in this path, and logs no record. The agent that reads the source is the
company's own (its token, its client): what it sees is up to the company.

## Running it on your own data

Do this on **your own machine**, against a **local** Supabase.

1. Follow the README's local setup (`supabase start`, `.env.local` from the printed keys,
   `pnpm dev`), and set `SECRETS_ENCRYPTION_KEY` (`openssl rand -base64 32`). Staging refuses to
   run without it.
2. `/admin` → Company → Connected agents → Create token (approval mode keeps an admin in the
   loop: the import waits in Drafted changes).
3. Give your agent the token, the MCP URL (`http://localhost:3000/api/mcp`) and the export.
   Ask it to check, fix, check again, then import.
4. Compare `get_register` with the source's own cap table before relying on it.
5. Afterwards, `supabase db reset` deletes everything local.

Tests use `lib/register/import/synthetic-payload.ts` only (fictional holders and documents).
