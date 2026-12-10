import { describe, expect, it } from "vitest";
import { actorLabel, changeBatchLabel, describeChange, describeDecision, mergeActivity, viaLabel, type AuditEntry, type ChangeDecision } from "./activity";

// Fictitious data only (Acme SAS).
const people = { "u-1": "Alice Martin" };
const entry = (p: Partial<AuditEntry>): AuditEntry => ({
  id: 1,
  created_at: "2026-12-05T10:00:00Z",
  actor: "agent:legal-bot",
  action: "INSERT",
  entity: "allocations",
  entity_id: "g-1",
  before: null,
  after: null,
  source_document: null,
  reason: null,
  via: null,
  approved_by: null,
  document_id: null,
  ...p,
});

describe("activity sentences", () => {
  it("labels actors and channels", () => {
    expect(actorLabel("agent:legal-bot")).toBe("legal-bot");
    expect(actorLabel("admin:alice@acme.test")).toBe("alice@acme.test");
    expect(actorLabel("unattributed:postgres")).toBe("System change (maintenance)");
    expect(viaLabel("mcp:Claude Code")).toBe("via MCP (Claude Code)");
    expect(viaLabel("admin-ui")).toBe("from the admin page");
    expect(viaLabel(null)).toBeNull();
  });

  it("describes a new grant", () => {
    const e = entry({ after: { user_id: "u-1", shares: 1200, equity_type: "BSPCE" } });
    expect(describeChange(e, people)).toBe("granted 1,200 BSPCE to Alice Martin");
  });

  it("describes a cancellation, a departure and an exercise", () => {
    const base = { user_id: "u-1", shares: 1200, equity_type: "BSPCE", cancelled_at: null, termination_date: null, exercised_shares: 0, lapsed_shares: 0 };
    expect(describeChange(entry({ action: "UPDATE", before: base, after: { ...base, cancelled_at: "2026-12-01" } }), people)).toBe(
      "cancelled Alice Martin's grant of 1,200 BSPCE"
    );
    expect(describeChange(entry({ action: "UPDATE", before: base, after: { ...base, termination_date: "2026-12-31" } }), people)).toBe(
      "set Alice Martin's departure date to Dec 31, 2026"
    );
    expect(describeChange(entry({ action: "UPDATE", before: base, after: { ...base, exercised_shares: 300, lapsed_shares: 100 } }), people)).toBe(
      "recorded 300 exercised and 100 lapsed on Alice Martin's grant of 1,200 BSPCE"
    );
    expect(
      describeChange(
        entry({
          action: "UPDATE",
          before: { ...base, pending_exercise_shares: 400 },
          after: { ...base, exercised_shares: 300, lapsed_shares: 100, pending_exercise_shares: 0 },
        }),
        people
      )
    ).toBe("recorded 300 exercised and 100 lapsed on Alice Martin's grant of 1,200 BSPCE and cleared the pending exercise");
    expect(
      describeChange(
        entry({
          action: "UPDATE",
          before: base,
          after: { ...base, pending_exercise_shares: 400, pending_exercise_date: "2026-04-01" },
        }),
        people
      )
    ).toBe("marked 400 shares pending exercise on Alice Martin's grant of 1,200 BSPCE");
    expect(
      describeChange(
        entry({
          action: "UPDATE",
          before: { ...base, pending_exercise_shares: 400 },
          after: { ...base, pending_exercise_shares: 0 },
        }),
        people
      )
    ).toBe("cleared the pending exercise on Alice Martin's grant of 1,200 BSPCE");
  });

  it("describes documents, links and facts", () => {
    expect(describeChange(entry({ entity: "documents", after: { title: "Plan BSPCE 2025", replaces_id: null } }), people)).toBe(
      'uploaded "Plan BSPCE 2025"'
    );
    expect(describeChange(entry({ entity: "document_links", after: { profile_id: "u-1" } }), people)).toBe(
      "linked a document to Alice Martin"
    );
    expect(describeChange(entry({ entity: "company_facts", after: { key: "share_price", effective_date: "2026-01-01" } }), people)).toBe(
      "set the company fact share_price, effective Jan 1, 2026"
    );
  });

  it("describes role and email changes", () => {
    const p = { full_name: "Alice Martin", email: "alice@acme.test", role: "user" };
    expect(describeChange(entry({ entity: "profiles", action: "UPDATE", before: p, after: { ...p, role: "admin" } }), people)).toBe(
      "made Alice Martin an admin"
    );
  });
});

describe("archive and decisions", () => {
  it("describes archiving and restoring a document", () => {
    const doc = { title: "Bad upload", superseded_at: null };
    expect(
      describeChange(entry({ entity: "documents", action: "UPDATE", before: { ...doc, archived_at: null }, after: { ...doc, archived_at: "2026-12-07T10:00:00Z" } }), people)
    ).toBe('archived "Bad upload" (hidden from holders, file kept)');
    expect(
      describeChange(entry({ entity: "documents", action: "UPDATE", before: { ...doc, archived_at: "2026-12-07T10:00:00Z" }, after: { ...doc, archived_at: null } }), people)
    ).toBe('restored "Bad upload" from the archive');
  });

  it("describes a rejection and merges it into the log by time", () => {
    const d: ChangeDecision = {
      id: "c-1",
      tool: "create_grant",
      summary: "Grant 200 BSPCE to Alice Martin",
      status: "rejected",
      proposed_by: "agent:legal-bot",
      decided_by: "admin:owner@acme.test",
      decided_at: "2026-12-05T11:00:00Z",
      decision_note: "Wrong date",
    };
    expect(describeDecision(d)).toBe("rejected legal-bot's draft: Grant 200 BSPCE to Alice Martin");
    const items = mergeActivity(
      [entry({ id: 2, created_at: "2026-12-05T12:00:00Z" }), entry({ id: 1, created_at: "2026-12-05T10:00:00Z" })],
      [d, { ...d, id: "c-2", decided_at: null }]
    );
    expect(items.map((i) => i.key)).toEqual(["a:2", "d:c-1", "a:1"]);
  });

  it("describes register entries from what the log holds in clear", () => {
    expect(describeChange(entry({ entity: "register_operations", after: { operation_number: 12, kind: "issuance", status: "posted" } }), people)).toBe(
      "posted operation no. 12 (issuance)",
    );
    expect(
      describeChange(entry({ entity: "register_operations", action: "UPDATE", before: { operation_number: 12, status: "pending" }, after: { operation_number: 12, status: "withdrawn" } }), people),
    ).toBe("marked operation no. 12 as withdrawn");
    expect(
      describeChange(entry({ entity: "register_grant_vesting", after: { total_months: 48, cliff_months: 12, vesting_start_date: "2025-01-15", vesting_end_date: "2026-06-30", replaces_id: "v-1" } }), people, "en-US"),
    ).toBe("changed a grant's vesting: 48 months, 12-month cliff, from Jan 15, 2025, ending Jun 30, 2026");
    expect(describeChange(entry({ entity: "shareholder_accounts", after: { account_number: 7, display_name: "enc:v1:xxxx" } }), people)).toBe("opened account no. 7");
    expect(describeChange(entry({ entity: "pool_authorizations", after: { quantity: 5000, authorized_on: "2025-03-01" } }), people, "en-US")).toBe(
      "authorized 5,000 rights on a share plan, on Mar 1, 2025",
    );
    expect(describeChange(entry({ entity: "some_new_table", action: "UPDATE", after: { id: "x" } }), people)).toBe("updated some new table");
  });

  it("names a run of similar register changes", () => {
    expect(changeBatchLabel(entry({ entity: "register_operations", after: { status: "posted" } }))).toBe("posted operations");
    expect(changeBatchLabel(entry({ entity: "register_grant_vesting", after: { replaces_id: null } }))).toBe("recorded the vesting of grants");
    expect(changeBatchLabel(entry({ entity: "shareholder_accounts", action: "UPDATE", after: { account_number: 7 } }))).toBeNull();
    expect(changeBatchLabel(entry({ after: { user_id: "u-1", shares: 1200 } }))).toBeNull();
  });
});
