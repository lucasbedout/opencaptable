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
| REST mirror | `GET /api/agent/tools`, `POST /api/agent/<tool_name>` with JSON args |
| Connect Claude Code | `claude mcp add --transport http equity <NEXT_PUBLIC_APP_URL>/api/mcp --header "Authorization: Bearer <token>"` |
| First call | ask the agent to run `get_cap_table` and walk through the warnings |
| New token (approval mode) | Owner: `/admin` → Company → Connected agents → Create token. Or `node --env-file=.env.prod bin/agent-token.mjs create <name> read write [--company <uuid>]` |
| Let a trusted agent write directly | Owner: "Make live" in Connected agents, or `... agent-token.mjs mode <name> live` |
| Back to approval | "Require approval", or `... agent-token.mjs mode <name> approval` |
| Revoke | "Revoke", or `... agent-token.mjs revoke <name>` |
| See tokens, modes, last client | `/admin` → Company → Connected agents, or `... agent-token.mjs list` |

### Tools (25)

| Tool | Scope | What it does |
|---|---|---|
| `get_cap_table` | read | Facts in effect, every holder + grants + vesting, pool usage, data-quality warnings |
| `get_holder` | read | One holder by email, all grants including cancelled, per-grant vesting |
| `list_holders` | read | All profiles with active share counts |
| `get_company_facts` | read | Facts in effect with provenance; `include_history` for every row |
| `get_audit_log` | read | Before/after history with `via`, `approved_by`, `document_id`, newest first |
| `search_documents` | read | Find documents by text, folder, grant or holder |
| `get_document` | read | Metadata, links, versions, and a 2-minute download URL |
| `list_pending_changes` | read | The approval inbox (`pending`) or decided changes (`history`) |
| `get_change` | read | One proposed change: preview, status, the admin's note, the result |
| `upsert_holder` | write | Add a holder to this company (login created if needed, no email sent) or rename them here |
| `change_holder_email` | write | Move a holder to a new email; grants stay attached. Refused if the person belongs to another company |
| `create_grant` | write | Record a grant from a signed or promised document |
| `update_grant` | write | Correct or amend fields; previous values stay in the audit log |
| `cancel_grant` | write | Soft-cancel (duplicates, never signed, forfeited) |
| `set_termination` | write | Holder left: vesting stops, unvested shares forfeited |
| `record_exercise` | write | Shares exercised and/or lapsed. Totals per grant, not increments. Clears a pending exercise |
| `set_pending_exercise` | write | Shares committed to exercise, proof not yet on file. `pending_shares: 0` clears it |
| `set_company_fact` | write | New dated fact: price, FMV, valuation, FD shares, pool, vesting, strike tiers, rounds, scenarios |
| `link_document` | write | Attach a stored document to a grant, a holder or a company fact |
| `attach_document` | write | Upload a file (base64, max 3 MB inline). **Applies directly**, see below |
| `import_grant` | write | One holder + grant in one change (adds the holder if new). **Always a draft**, whatever the mode |
| `import_cap_table` | write | A whole .xlsx / .csv / PDF: stores the file, one `import_grant` draft per row, totals. **Always drafts** |
| `search_knowledge` | read | Curated equity resources from opencaptable.dev. See [Knowledge base tools](#knowledge-base-tools) |
| `get_rules` | read | US or France equity rules from opencaptable.dev |
| `get_benchmarks` | read | Market benchmarks (pool size, grant sizes, ...) from opencaptable.dev |

Every write needs a `reason` and either `source_document` (text reference) or `document_id`
(a file uploaded with `attach_document`, preferred: the change then points to the real file).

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
- `attach_document` is the one write that applies directly: a new file is visible to admins only
  until it is linked, and linking (`link_document`, or `document_id` on a write) goes through approval.

### Importing a cap table

`import_cap_table` takes `file_name`, `content_base64` (max 3 MB) and `reason`; optional `sheet`,
`mapping` (field to column header, e.g. `{"email": "Work email", "shares": "Nb BSPCE"}`),
`default_equity_type` and `expected_total_shares`. Spreadsheets are parsed without AI and the
columns are guessed from English or French headers. A PDF is read to text locally and structured by
an AI model (the company's own key, or the free default capped per company per month). The answer
lists the drafts, the rows skipped with their problems, and the totals by type compared with a
"Total" line in the file or `expected_total_shares`. Nothing changes until an admin applies the
batch in `/admin` → Drafted changes or `/onboarding/import`.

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
  it. Downloads are 2-minute signed URLs handed out by `/api/documents/<id>` after an access check
  made by the database (RLS).
- Objects live under `<company_id>/`. A holder sees the documents linked to their own grants or
  membership, on their dashboard. Admins of the company see all of it. Unlinked files are admin-only.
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
                    lib/agent/tools.ts  validation + the 20 tools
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
 /dashboard ── your documents (RLS) ── /api/documents/<id> → signed URL
```

- `lib/calculations.ts` takes facts as an argument; no figure lives in code.
- Missing facts fall back to neutral zeros (`lib/default-facts.ts`) and `get_cap_table` warns.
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
| Write returns `pending_approval` | Expected in approval mode. An admin applies it in Drafted changes |
| Change `failed` on Apply: "data changed after" | Someone changed the row meanwhile. Reject it; the agent proposes again |
| "The approval inbox already holds 50" | Review the inbox before the agent proposes more |
| Activity says `via MCP (unknown client)` | The client never called `initialize` with `clientInfo` on this token |
| `attach_document`: "does not match its extension" | The bytes are not that file type (e.g. an HTML error page saved as .pdf) |
| Holder cannot see a document | It is not linked to their grant or profile, or a newer version replaced it |
| Cap table says `code-fallback` | A `company_facts` key is missing or invalid; set it with `set_company_fact` |
