# Agents & MCP: setup and guide

AI agents maintain the equity data from signed documents. They read and propose changes through a
hosted MCP server. By default an agent's write is **drafted, not applied**: it waits in
`/admin` → Drafted changes until an admin applies it. Every change, applied or not, is recorded
with who made it and how ("via MCP (Claude Code)"). Decisions: [ADR-0003](adr/0003-agents-write-equity-to-db.md),
[ADR-0004](adr/0004-approval-inbox-and-documents.md).

**One token, one company (ADR-0006).** A token belongs to the company it was created in. The
server reads the company from the token, never from a request: every tool only sees and changes
that company, and tools reject arguments they do not declare (there is no company argument).

## 1. Try it

| What | How |
|---|---|
| MCP endpoint | `<NEXT_PUBLIC_APP_URL>/api/mcp` (Streamable HTTP, bearer token) |
| REST mirror | `GET /api/agent/tools`, `POST /api/agent/<tool_name>` with JSON args. Spec: `GET /api/openapi.json` |
| Connect Claude Code | `claude mcp add --transport http equity <NEXT_PUBLIC_APP_URL>/api/mcp --header "Authorization: Bearer <token>"` |
| First call | ask the agent to run `get_cap_table` and walk through the warnings |
| New token (approval mode) | Owner: `/admin` → Company → Connected agents → Create token. Or `node --env-file=.env.prod bin/agent-token.mjs create <name> read write [--company <uuid>]` |
| Let a trusted agent write directly | Owner: "Make live" in Connected agents, or `... agent-token.mjs mode <name> live` |
| Back to approval | "Require approval", or `... agent-token.mjs mode <name> approval` |
| Revoke | "Revoke", or `... agent-token.mjs revoke <name>` |
| See tokens, modes, last client | `/admin` → Company → Connected agents, or `... agent-token.mjs list` |

### Tools (34)

| Tool | Scope | What it does |
|---|---|---|
| `get_cap_table` | read | Facts in effect, every holder + grants + vesting, pool usage (same math as the admin screen), data-quality warnings |
| `get_holder` | read | One holder by email, all grants including cancelled, per-grant figures and vesting |
| `list_holders` | read | All profiles with the same share figures as `get_holder` |
| `get_company_facts` | read | Facts in effect with provenance; `default_vesting` says "not recorded" when none is; `include_history` for every row |
| `get_audit_log` | read | Writes (before/after, `via`, `approved_by`, `document_id`) and drafts (status, proposer, client, decider), newest first. `include_drafts: false` for writes only |
| `search_documents` | read | Find documents by text, folder, grant, holder or shareholder account (`account_number`). Archived documents only with `include_archived: true` |
| `get_document` | read | Metadata, links, versions, and a 2-minute download URL |
| `list_pending_changes` | read | The approval inbox (`pending`) or decided changes (`history`) |
| `get_change` | read | One proposed change: preview, status, the admin's note, the result |
| `list_webhooks` | read | The company's outbound webhooks (URL, events, health) and the last 20 deliveries. Never a secret. Admins manage webhooks in /admin, see [webhooks.md](webhooks.md) |
| `export_ocf` | read | The cap table as an OCF 1.2.0 package (manifest + files as JSON). Audited. See [ocf.md](ocf.md) |
| `upsert_holder` | write | Add a holder to this company (login created if needed, no email sent) or rename them here |
| `change_holder_email` | write | Move a holder to a new email; grants stay attached. Refused if the person belongs to another company |
| `create_grant` | write | Record a grant from a signed or promised document. Vesting required: `vesting_template` or the terms |
| `update_grant` | write | Correct or amend fields; previous values stay in the audit log |
| `cancel_grant` | write | Soft-cancel (duplicates, never signed, forfeited) |
| `set_termination` | write | Holder left: vesting stops, unvested shares forfeited |
| `record_exercise` | write | Shares exercised and/or lapsed. Totals per grant, not increments. Clears a pending exercise |
| `set_pending_exercise` | write | Shares committed to exercise, proof not yet on file. `pending_shares: 0` clears it |
| `set_company_fact` | write | New dated fact: price, FMV, valuation, FD shares, pool, vesting, strike tiers, rounds, scenarios |
| `link_document` | write | Attach a stored document to a grant, a holder, a company fact or a shareholder account (`account_number`; admins only see it, not the account's holder) |
| `attach_document` | write | Upload a file (base64, max 3 MB inline). In approval mode the upload is a draft too, see below |
| `import_grant` | write | One holder + grant in one change (adds the holder if new). **Always a draft**, whatever the mode |
| `import_cap_table` | write | A whole .xlsx / .csv / PDF: stores the file, one `import_grant` draft per row, totals. **Always drafts** |
| `get_register` | read | The shareholder register on a date: each holder per class, issued, fully diluted, share capital, pools |
| `list_register_operations` | read | Posted register movements in order, with their lines |
| `check_register_import` | read | Dry run of a register import: what would be created, problems with keys and options, differences, the register after. Writes nothing |
| `import_register` | write | Publish a checked register import in one transaction, or nothing. Same arguments as the check, plus `reason` |
| `set_holder_group` | write | Classify a register account (`account_number` or `source_id`) as `founder`, `investor`, `employee` or `other` (`null` clears). Groups the company overview's ownership |
| `set_grant_vesting` | write | Record a register grant's vesting terms (`operation_number`, holder or `line_no`, `vesting_start_date`, `cliff_months`, `total_months`, and `vesting_end_date` when the holder left: vesting stops on that date). A new call replaces the terms in force; history is kept |
| `search_knowledge` | read | Curated equity resources from opencaptable.dev. See [Knowledge base tools](#knowledge-base-tools) |
| `get_rules` | read | US or France equity rules from opencaptable.dev |
| `get_benchmarks` | read | Market benchmarks (pool size, grant sizes, ...) from opencaptable.dev |
| `export_cap_table` | read | The cap table as CSV text or JSON rows: one row per grant (`view: "grants"`) or per member (`view: "holders"`). Audited. See [REST API and OpenAPI](#rest-api-and-openapi) |

The count above is checked by a test (`lib/agent/qa-fixes.test.ts`): add a row here when you add a tool.

Every write needs a `reason` and either `source_document` (text reference) or `document_id`
(a file uploaded with `attach_document`, preferred: the change then points to the real file).
Neither is listed as required in the schema: the server checks that one of them is there.

`update_grant` refuses a change that changes nothing ("No change: shares is already 10000") and
drafts nothing. Fields already at the requested value are dropped from the change. When only
`vesting_months` changes and the grant's yearly percentages no longer fit the new length, they
fall back to the company default, or to linear when the default does not fit either.

### REST API and OpenAPI

Every MCP tool is also a REST endpoint: `POST /api/agent/<tool_name>` with the arguments as a JSON
body and the same bearer token. The answer is `{"result": ...}`, or `{error, message}` with a status
code.

`GET /api/openapi.json` describes all of it as an OpenAPI 3.1 document: one operation per tool
(request body = the tool's `inputSchema`, scope in the description and in `x-scope`), the error
responses, the CSV exports, `/api/health`, and the public knowledge base on its own server
(`https://opencaptable.dev/api/kb`). It is public, needs no token, holds no company data, and is
generated at runtime from the tool definitions, so it always matches the server. Load it in any
OpenAPI client (Swagger UI, Postman, an SDK generator) or give it to an agent.

| Status | `error` | When |
|---|---|---|
| 400 | `invalid_input` | Bad or unknown argument, body not JSON |
| 401 | `unauthorized` | Missing, malformed, unknown or revoked token |
| 403 | `forbidden` | The token lacks the scope (`read` or `write`) |
| 404 | `not_found` | Unknown tool, or an id that is not in the token's company |
| 409 | `conflict` | Duplicate or conflicting change |
| 429 | `rate_limited` | Over 60 calls a minute. `Retry-After` header and `retry_after_seconds` |
| 500 | `internal` | Unexpected error (logged on the server) |
| 503 | `unavailable` | Database, storage or knowledge base down. `Retry-After` header |

```bash
APP=https://app.opencaptable.dev          # or your own NEXT_PUBLIC_APP_URL
TOKEN=eqa_...                              # from /admin > Company > Connected agents

# The spec (no token needed)
curl -s $APP/api/openapi.json | jq '.paths | keys'

# Tools this token may call
curl -s -H "Authorization: Bearer $TOKEN" $APP/api/agent/tools | jq '.tools[].name'

# Run a tool
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"email": "someone@example.com"}' $APP/api/agent/get_holder

# The cap table as a CSV file (read scope)
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"format": "csv"}' $APP/api/agent/export_cap_table | jq -r .result.csv > cap-table.csv
```

### Cap table export (CSV)

- Admins: `/admin` → People & grants → **Export CSV** downloads
  `<short-name>-cap-table-YYYY-MM-DD.csv` (`GET /api/admin/export/cap-table.csv`), one row per
  active grant: holder name, email, type, grant reference, shares, grant date, vesting start, cliff
  months, vesting months, yearly %, strike price, subscription price (BSA), vested today, exercised,
  forfeited or lapsed, remaining, status, departure date. **Holders CSV**
  (`GET /api/admin/export/holders.csv`) gives one row per member with the totals of their active
  grants. Owner or admin only, with MFA when the company requires it.
- Agents: `export_cap_table` (read scope) returns the same rows, `format: "csv"` (the file as text
  in `result.csv`) or `"json"` (`result.rows`), `view: "grants"` or `"holders"`.
- The figures are the ones the admin grants table shows (`grantPosition` in `lib/allocations.ts`).
  Cliff, length and yearly % are the grant's own recorded terms: empty when the grant records none.
- Format: UTF-8 with BOM (Excel shows accents right), comma separated, CRLF, RFC 4180 quoting. A
  text cell starting with `=`, `+`, `-`, `@`, tab or carriage return gets a leading `'`, so a name
  can never run as a spreadsheet formula.
- Every export is written to the audit log (`entity: "exports"`, who, when, which export, how many
  rows) and shows in `/admin` → Activity. If that entry cannot be written, the export is refused
  (503): no unaudited copy leaves the app.
- A French "registre des mouvements de titres" export is not offered: the data model records grants
  of BSPCE, BSA and options and their exercise, not share issues and transfers between
  shareholders, which that register lists.

### Rate limits

`/api/mcp` and `/api/agent/*` allow 60 requests per minute per token, and 20 per minute per IP for
calls without a valid token. Over the limit the answer is HTTP 429 with `Retry-After` (seconds) and
a JSON body (JSON-RPC error `-32029` on `/api/mcp`, `{"error": "rate_limited"}` on the REST mirror).
The counters live in Postgres (`rate_limit_hit`), so they hold across serverless instances. If the
counter cannot be reached (database down) the call is refused (fail closed) with HTTP 503 and
`Retry-After: 5` (JSON-RPC error `-32603` "Service unavailable, retry in a few seconds.", or
`{"error": "unavailable"}` on the REST mirror), never a 429.

### Figures, vesting and bounds

- Share figures per grant come from one helper (`lib/agent/holder-figures.ts`, built on the admin
  screen's `grantPosition`): granted, vested, exercised, lapsed, forfeited, remaining, held. The pool
  is `lib/company-facts-pool.ts`, the same function the admin screen uses: granted minus lapsed minus
  leavers' forfeited unvested shares; exercised shares stay used. `get_cap_table`, `get_holder`,
  `list_holders` and the admin screen agree.
- Vesting is never invented. A grant vests by its own terms or by the company's recorded
  `default_vesting` fact. Without either, tools report `vesting: "not recorded"` and `vested: null`.
- `create_grant` / `import_grant` require the vesting: `vesting_template` (the admin form templates
  of `lib/vesting-templates.ts`: `standard_4y_1y_cliff`, `backloaded_4y_10_20_30_40`, `3y_1y_cliff`,
  `no_vesting` = fully vested at grant, `custom` with the terms; or `company_default` when one is
  recorded) or `cliff_months` + `vesting_months` (+ `vesting_yearly_pct`; 0 months and 0 cliff = no
  vesting). `record_exercise` / `set_pending_exercise` on a grant without recorded vesting warn that
  the vested check could not be made; a departure on such a grant shows "cannot be computed" for the
  forfeiture in Drafted changes. The terms are stored on the
  grant. A BSA needs `subscription_price` (0 only when given).
- Bounds (`lib/validation.ts`, shared with the CSV import and the admin routes): share counts 1 to
  2,147,483,647; dates 1900-01-01 to 2100-12-31; vesting and cliff 0 to 120 months, cliff at most the
  length, yearly % each 0 to 100 summing to 100; strike, share price and FMV at most 1,000,000 per
  share; valuation at most 1e13. A grant larger than the pool left or the fully diluted count is a
  warning, not an error. A new grant to a holder with a departure date is flagged in the warnings and
  the draft summary.
- Names, references and notes are normalised (NFC, no control, bidi override or zero-width
  characters, whitespace collapsed); HTML tags are removed from names. Screens render text, not HTML.
  Document titles are normalised the same way and never path-like (`../../etc/passwd.pdf` is stored
  as `passwd.pdf`); the default title is the cleaned file name.

### Errors

Tool errors are JSON: `{error, message}` with a 4xx / 5xx status on the REST mirror, `isError: true`
on MCP. Raw database or storage messages are logged on the server and never returned. A request
that an upstream firewall blocks comes back as `invalid_input`, not as an HTML page.

### Approval mode (default)

- A write tool call in approval mode is validated exactly as a live write (bad input fails at
  once), then stored in `pending_changes` with a before/after preview. The agent gets
  `{status: "pending_approval", change_id, summary, expires_at}`.
- An admin applies or rejects it in `/admin` → Drafted changes, with an optional note the agent
  can read with `get_change`.
- Applying re-runs the same tool with the same arguments. It is refused (status `failed`) if the
  target changed after the proposal (stale check on the row's `updated_at`, or the latest fact id).
- Pending changes expire after 7 days. At most 50 can wait at once.
- Applied changes are audited with the agent as actor, `via` = its channel, and `approved_by` =
  the admin.
- `attach_document` drafts too. The bytes go to storage at once under an id-based path, with no
  `documents` row, so nobody can open them. The answer carries the future `document_id`: pass it to
  later writes right away. Applying any of those applies the upload first (same admin). A rejected
  or expired upload leaves its bytes in storage, unregistered (files are never deleted).

### Importing a cap table

`import_cap_table` takes `file_name`, `content_base64` (max 3 MB) and `reason`; optional `sheet`,
`mapping` (field to column header, e.g. `{"email": "Work email", "shares": "Nb BSPCE"}`),
`default_equity_type` and `expected_total_shares`. Spreadsheets are parsed without AI and the
columns are guessed from English or French headers. A PDF is read to text locally and structured by
an AI model (the company's own key, or the free default capped per company per month). The answer
lists the drafts, the rows skipped with their problems, and the totals by type compared with a
"Total" line in the file or `expected_total_shares`. Nothing changes until an admin applies the
batch in `/admin` → Drafted changes or `/onboarding/import`.

Importing the same file again (same bytes, any name) or a row whose grant is already waiting in the
inbox (same holder, type, quantity and grant date) drafts nothing for that row: it is skipped with
"already drafted: ..." and counted in `totals.alreadyDrafted`. When applied, `import_grant` refuses
a grant already recorded from the same import file, even with `allow_duplicate`.

### Migrating a shareholder register

The register (holders, classes, pools, every movement) is imported by an agent, from whatever the
company has: another cap table product's exports, a spreadsheet, signed minutes. The app has no
import screen and knows no product's format: the agent maps the source to records.

1. Read the source. Write down one record per holder (`accounts`), class (`classes`), pool
   (`pools`) and movement (`movements`), with the fields listed in each tool's schema
   (`lib/register/import/fields.ts`). Give every record the source's own id in `source_id` and
   pick a `source` namespace (`equify`, `carta`, `minutes`...): the same id from the same source
   is the same record, so importing again adds nothing.
2. Put both sides of a movement on one record: `from` / `to` for a transfer, `class` / `to_class`
   and `quantity` / `to_quantity` for a conversion or an exercise. Movements refer to holders by
   `source_id` (or name) and to classes by `code`.
3. If the source has its own cap table, send it as `cap_table` (holder, class, quantity) with
   `as_of`: the check compares it with the register the import produces.
4. `check_register_import` with all of it. Each problem has a `key`, a message, the records it
   comes from (`movements[3]`) and its options. Fix the records, or answer in `decisions`
   (`{"<key>": {"action": "use", "id": "<candidate>"}}`, `create`, `kind`, `exclude`, or
   `accept` with a reason for differences). Check again until `ready` is true.
5. `import_register` with the same arguments and a `reason`. In approval mode it becomes one
   pending change, applied by an admin; in live mode it publishes at once. Everything is written in
   one transaction, or nothing. The payload is kept as an admin-only document.

Size: up to 20 000 records per call. Split a larger history by date: later imports see the
earlier ones (same source ids) and add only what is new.

### Attribution ("via MCP (Claude)")

At `initialize`, the server records the MCP client's name (`clientInfo.title` or `.name`, e.g.
"Claude Code") on the token. Every later call from that token is written with
`changed_via = "mcp:<client>"`; the REST mirror writes `api`; admin screens write `admin-ui`.
The audit trigger copies `changed_via`, `approved_by` and `document_id` into `equity_audit_log`.
`/admin` → Activity turns each row into a sentence.

### Documents

- Folders: `bylaws` (Statuts), `meetings` (AG & PV), `plans` (BSPCE / BSA plans),
  `grant_letters` (Lettres d'attribution), `register` (Registre), `fundraising` (Levées), `other`.
- Private bucket `equity-documents`; no storage policies, so only the server (service role) reads
  it. Files are encrypted at rest ([encryption.md](encryption.md)): `/api/documents/<id>` streams
  the decrypted file after an access check made by the database (RLS); `get_document` hands an
  agent a 2-minute app link (`/api/documents/<id>/download`, HMAC-signed).
- Objects live under `<company_id>/`. A holder sees the documents linked to their own grants or
  membership, on their dashboard. Admins of the company see all of it. Unlinked files are admin-only.
- File names are cleaned (`lib/filenames.ts`: no folders, no control characters, max 200
  characters, extension kept) and only used as the display and download name. Storage paths are
  `<company_id>/<folder>/<document id>.<ext>`, built from ids.
- Never deleted, never edited: a new version (`replaces_document_id`) supersedes the old one and
  takes over its links. Same bytes (SHA-256) are not stored twice.
- Accepted: PDF, PNG, JPEG, DOCX, XLSX. The server checks the file's first bytes, not just the
  extension. Admin uploads go straight from the browser to Storage (up to 25 MB) and are then
  re-read, typed and hashed on the server.

### Exercise and lapse

`record_exercise` sets two totals on a grant: `exercised_shares` (with `exercise_date`, and
`exercise_price` defaulting to the strike) and `lapsed_shares` (with `lapsed_date`).
`exercised + lapsed` can never exceed the grant's shares (the database enforces it). Exercised
shares stay in the holder's total; lapsed shares leave it and return to the pool. Exercising
more than was vested on `exercise_date` is allowed but returned as a warning.

`set_pending_exercise` records a commitment that is not yet an exercise. `pending_shares` is the
total still waiting on proof (signed subscription form, strike payment), with an optional
`expected_date` and `note`. Those shares stay outstanding: they are not added to exercised or
lapsed, and they still count in vesting. `exercised + lapsed + pending` cannot exceed the grant.
Pass `pending_shares: 0` to clear. `record_exercise` with `exercised_shares > 0` clears the
pending state in the same write. A lapse-only `record_exercise` leaves it in place when it still
fits. The amount the holder will pay is `pending_shares x strike_price`: each grant returns it as
`pendingExerciseAmount` and `get_cap_table` sums it in `totals.pending_exercise_amount`.
See [ADR-0005](adr/0005-pending-exercise.md).

### Funding round dates

`funding_rounds[].date` takes `YYYY-MM-DD`, `YYYY-MM`, `YYYY` or `null`. Record only what the
document says. A `funding_rounds` fact replaces the whole list: always send every round.

### Knowledge base tools

Three read tools answer background questions from the public knowledge base on
[opencaptable.dev](https://opencaptable.dev). Results are not legal or tax advice.

| Tool | Arguments | Calls |
|---|---|---|
| `search_knowledge` | `q` (required), `geo` (`US`, `France`, `Europe`, `Global`), `audience` (`employee`, `founder`, `both`), `format`, `limit` (default 10, max 50) | `GET {KB_URL}/api/kb/resources` |
| `get_rules` | `geo` (`US` or `France`, required), `topic` | `GET {KB_URL}/api/kb/rules` |
| `get_benchmarks` | `metric` (part of the name, sent as `q`), `geo` | `GET {KB_URL}/api/kb/benchmarks` |

- Every result has `source` (the request URL), `table`, `count`, `caveats` and `items`. Pass the
  caveats on to the user.
- They never read company data and never touch the database. Only the tool's own arguments go to
  the site. They still need a token with the `read` scope, and they skip the approval inbox.
- Responses are cached for an hour. A request times out after 5 seconds.
- Site down or slow: the tool returns an error the agent can read (`unavailable`, HTTP 503 on the
  REST mirror). Nothing else breaks.
- `KB_URL` sets the site, default `https://opencaptable.dev`.

### Brief to give a reconciliation agent

> Connect to the equity MCP server. Run `get_cap_table`. For every warning, find the signed
> document, upload it with `attach_document`, then propose the fix with its `document_id`:
> `update_grant` (set both `grant_date` and `vesting_start_date`, strike and subscription price as
> written), `cancel_grant` for duplicates or grants never signed, `set_company_fact` for company
> figures. Your writes wait for an admin: check them with `list_pending_changes` and read the
> admin's notes with `get_change`. Never link a document to a holder it does not concern.

## 2. Architecture

```
 Agent (Claude Code, Grok bot, ...)
   │  Authorization: Bearer eqa_...      initialize → clientInfo name saved on the token
   ▼
 /api/mcp (JSON-RPC)                      /api/agent/[tool] (REST)
   └──────────────► lib/agent/auth.ts   token → identity {actor, scopes, mode, via}
                    lib/agent/tools.ts  validation + the 34 tools
                          │
              mode = approval ──► lib/agent/approvals.ts  dry run → pending_changes
              mode = live     ──► write with updated_by / changed_via / approved_by / document_id
                          ▼
                 Supabase Postgres + Storage (bucket equity-documents, private)
                 ├─ allocations, profiles, company_facts
                 ├─ documents, document_links     (never deleted)
                 ├─ pending_changes               (approval inbox, 7-day expiry)
                 ├─ equity_audit_log              (append-only, trigger-written)
                 └─ agent_tokens                  (hashes, scopes, mode, client_name)
                          ▲
 /admin ── /api/admin/{changes,documents,activity,agents} (admin only)
 /dashboard ── your documents (RLS) ── /api/documents/<id> → decrypted file
```

- `lib/calculations.ts` takes facts as an argument; no figure lives in code.
- Missing facts count as 0 in calculations (`lib/default-facts.ts`). `get_cap_table` warns with the missing keys by name ("Not recorded yet: valuation, ..."); record each with `set_company_fact`.
- `strike_price` must be greater than 0 in `create_grant`, `import_grant` and `update_grant`: every equity type has an exercise price. A 0 is refused as "Strike price required".
- Agent routes skip the cookie session refresh and CSRF check in `lib/supabase/middleware.ts`
  (they carry no cookies).

### Safety model

- Scoped tokens (`read` or `read` + `write`), revocable, plaintext never stored, approval mode by default.
- Every write validated, needs a reason and a source; nothing hard-deleted.
- `equity_audit_log`, `company_facts`, `documents`, `document_links`, `pending_changes` reject
  DELETE and TRUNCATE (documents also reject edits, except being superseded).
- Undo a bad change: read `before` in `get_audit_log`, then `update_grant` / `cancel_grant`, or a
  newer `company_facts` row.

## 3. Environment & configuration

| Variable | Used by |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | app |
| `SUPABASE_SERVICE_ROLE_KEY` | server routes, agent tools, token CLI. **Never give it to an agent.** |
| `NEXT_PUBLIC_APP_URL` | CSRF allow-list, MCP instructions, admin page |
| `NEXT_PUBLIC_COMPANY_NAME`, `NEXT_PUBLIC_CURRENCY` | MCP server title and instructions |
| `KB_URL` | Knowledge base tools. Default `https://opencaptable.dev` |

Full list: `.env.local.example`.

## 4. Issues faced & solutions

| Symptom | Root cause | Fix |
|---|---|---|
| Team said the numbers were wrong | Grants seeded by migrations and local scripts that did not compose | Agents reconcile from documents; `get_cap_table` flags duplicates and unverified rows |
| Strike wrong on some grants | `grant_date` held the vesting start date on old rows | `vesting_start_date`; agents pass the strike from the document; tier mismatch is a warning |
| Admin "Add Allocation" stored a fixed strike | Form defaulted to a hard-coded value | Empty field → server derives from `strike_tiers` |
| Subscription price charged on BSPCE/SO | Applied to every type | Per-grant `subscription_price` |
| CSRF check bypassable | `origin.startsWith(allowed)` | Exact origin match |
| Audit could credit the previous writer | Trigger read `updated_by` even when the write did not set it | Credit only when attribution columns changed; else `unattributed:<role>` |
| `TRUNCATE` could wipe the log | Row triggers do not fire on TRUNCATE | Statement-level `BEFORE TRUNCATE` triggers |
| Company Journey showed one round | An agent saved `funding_rounds` with only the rounds it could prove; each save replaces the list | Send every round; approval mode now shows the before/after |
| Agent writes went live with no review | ADR-0003 design | Approval mode by default (ADR-0004) |
| Local test logins failed: "Database error querying schema" | Seeded `auth.users` had NULL token columns | Seed sets them to `''` |

## 5. File locations

| What | Where |
|---|---|
| MCP route | `app/api/mcp/route.ts` |
| REST route | `app/api/agent/[tool]/route.ts` |
| OpenAPI document | `lib/openapi.ts` (tests `lib/openapi.test.ts`), `app/api/openapi.json/route.ts` |
| CSV export | `lib/export/*`, `lib/agent/tools-export.ts`, `app/api/admin/export/*` |
| Tools + validation | `lib/agent/tools.ts` |
| Approval inbox | `lib/agent/approvals.ts`, `app/api/admin/changes/route.ts`, `components/admin/changes-panel.tsx` |
| Token auth | `lib/agent/auth.ts`; CLI `bin/agent-token.mjs` |
| Documents | `lib/documents.server.ts`, `lib/documents.ts`, `app/api/admin/documents`, `app/api/documents/[id]` |
| Activity sentences | `lib/activity.ts` (tests `lib/activity.test.ts`), `components/admin/activity-panel.tsx` |
| Facts | `lib/company-facts.ts`, `lib/company-facts.server.ts`, `lib/default-facts.ts` |
| Equity math | `lib/calculations.ts` (tests `lib/calculations.test.ts`) |
| Schema | `supabase/migrations/` |

## 6. Troubleshooting

| Problem | Check |
|---|---|
| `401` from `/api/mcp` | Header is exactly `Authorization: Bearer eqa_...`; token not revoked |
| Tool returns `forbidden` | Token lacks `write` |
| `429` with `Retry-After` | More than 60 calls a minute on this token. Wait, then retry |
| `update_grant`: "No change" | The grant already has those values. Nothing was drafted |
| Write returns `pending_approval` | Expected in approval mode. An admin applies it in Drafted changes |
| Change `failed` on Apply: "data changed after" | Someone changed the row meanwhile. Reject it; the agent proposes again |
| "The approval inbox already holds 50" | Review the inbox before the agent proposes more |
| Activity says `via MCP (unknown client)` | The client never called `initialize` with `clientInfo` on this token |
| `attach_document`: "does not match its extension" | The bytes are not that file type (e.g. an HTML error page saved as .pdf) |
| Holder cannot see a document | It is not linked to their grant or profile, or a newer version replaced it |
| Cap table says `code-fallback` | A `company_facts` key is missing or invalid; set it with `set_company_fact` |
