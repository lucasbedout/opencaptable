# ADR-0003: The database is the equity source of truth, written by agents

- Status: Accepted
- Date: 2026-12-02
- Supersedes: [ADR-0001](0001-config-as-code.md)

## Context

The team reported wrong numbers. Root causes: grants loaded by one-off seed migrations and
local `fix-*.ts` scripts that did not compose (duplicates, conflicting dates); `grant_date`
holding the vesting start date while also driving the strike; company figures frozen in code;
no edit path and no audit trail. The founder's AI agents hold the full context of what was
signed and committed, and should maintain the data directly.

ADR-0001 said "if we later need non-dev editing, revisit with a DB-backed table plus an audit
log". This is that revisit.

## Decision

- Grants (`allocations`) and company facts (`company_facts`) live only in the database.
  No equity value is hard-coded in code, seeds or migrations.
- Agents write through a hosted MCP server (`/api/mcp`) and a REST mirror (`/api/agent/*`),
  authenticated by scoped bearer tokens (`agent_tokens`, sha256-hashed, `read` / `write`).
- **Writes go live immediately** (founder's decision). Safety is enforced in the database,
  not by a review queue:
  - every write must carry `source_document` and `reason`;
  - a trigger writes before/after of every change to `equity_audit_log`, from any path
    (agent, admin UI, SQL), with the actor taken from `updated_by` / `created_by`;
  - `equity_audit_log` and `company_facts` are append-only (UPDATE/DELETE raise);
  - grants are never deleted, only cancelled (`cancelled_at`);
  - duplicate grants (same holder, type, share count) are rejected unless explicit.
- Company facts are dated: the newest row with `effective_date <= today` wins.

## Consequences

- A wrong agent write is visible to employees until corrected. Mitigation: the audit log
  holds the previous values, `update_grant` / `cancel_grant` / a newer fact row reverts it,
  and `get_cap_table` surfaces data-quality warnings.
- `lib/constants-public.ts` remains only as a fallback when `company_facts` is empty or
  invalid; the UI and `get_cap_table` flag that state (`source: "code-fallback"`).
- Strike is no longer derived silently for agent writes: agents pass the strike written in
  the document; a mismatch with the strike tiers is returned as a warning.
