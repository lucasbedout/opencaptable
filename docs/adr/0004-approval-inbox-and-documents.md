# ADR-0004: Agent writes wait for approval; changes point to real documents

Date: 2026-12-05. Status: accepted. Amends [ADR-0003](0003-agents-write-equity-to-db.md).

## Context

ADR-0003 made agents the writers of equity data, with writes going live at once. In practice:

- An agent can be right about what it proves and still wrong about the result. One saved
  `funding_rounds` with only the round it could prove, which wiped the others from every
  dashboard. Nobody saw the change before employees did.
- `source_document` was free text ("PV AGE, Drive folder X"). Nobody could open it from the
  audit log, and employees could not see the documents behind their own grants.
- The audit log said which token wrote, not through which client.

## Decision

1. **Approval mode by default.** Tokens carry `mode` (`approval` | `live`, default `approval`).
   In approval mode, every equity write is dry-run (full validation, before/after preview) and
   stored in `pending_changes`. An admin applies or rejects it in `/admin` → Drafted changes.
   Apply re-runs the same tool, refuses stale changes, and records `approved_by`. Pending changes
   expire after 7 days; at most 50 wait at once. `live` is an explicit per-token opt-in.
2. **Documents are first-class.** Files go to a private Storage bucket, registered in `documents`
   (hash, type checked from the bytes, folder, version chain) and attached through
   `document_links` to a grant, a holder or a company fact. Writes take `document_id`.
   Never deleted: new versions supersede old ones. Holders read the documents linked to them;
   the database decides (RLS), the app only signs 2-minute URLs.
3. **Attribution of the channel.** `changed_via` on every equity row (`mcp:<client>`, `api`,
   `admin-ui`), copied with `approved_by` and `document_id` into `equity_audit_log` by the trigger.
4. **Uploading is not an equity change.** `attach_document` applies directly (a new file is
   admin-only); linking it to a person goes through approval, because that is what exposes it.

## Consequences

- Agents must poll `get_change` / `list_pending_changes` to know whether a change landed.
- An admin has to visit the inbox. The tab shows a count.
- Apply runs as the agent's identity with the admin as approver: the audit reads
  "grok-bot … via MCP (Grok), approved by an admin".
- Switching an agent to `live` is a deliberate act that needs the service-role key (`bin/agent-token.mjs mode`). It is not in the audit log yet.
