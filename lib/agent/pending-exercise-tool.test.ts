import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbAllocation } from "@/lib/database.types";
import type { AgentIdentity } from "./auth";

// Dry-run the write tools the way approval mode does (previewTool), with the
// database replaced by one in-memory grant. Nothing is written.
const { grantBox } = vi.hoisted(() => ({ grantBox: { row: null as DbAllocation | null } }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const api = {
        select() {
          return api;
        },
        eq() {
          return api;
        },
        is() {
          return api;
        },
        order() {
          return api;
        },
        update() {
          return api;
        },
        maybeSingle: async () => {
          if (table === "allocations") return { data: grantBox.row, error: null };
          if (table === "company_members")
            return { data: { full_name: "Casey Lee", email: "casey@acme.test" }, error: null };
          return { data: null, error: null };
        },
        single: async () => ({ data: grantBox.row, error: null }),
      };
      return api;
    },
  }),
}));

vi.mock("@/lib/company-facts.server", async () => {
  // A recorded default vesting: the vested check needs a known schedule (no code fallback).
  const { factsWithRecordedVesting } = await import("@/lib/test/facts-fixture");
  return { getCompanyFacts: async () => factsWithRecordedVesting() };
});

import { findTool, TOOLS, ToolError } from "./tools";
import { previewTool } from "./approvals";

const GRANT_ID = "00000000-0000-4000-8000-000000000011";
const COMPANY_ID = "00000000-0000-4000-8000-0000000000c1";
const agent: AgentIdentity = {
  id: "token-1",
  companyId: COMPANY_ID,
  name: "test-bot",
  scopes: ["read", "write"],
  mode: "live",
  actor: "agent:test-bot",
  via: "api",
  clientName: null,
};

function grant(overrides: Partial<DbAllocation> = {}): DbAllocation {
  return {
    id: GRANT_ID,
    company_id: COMPANY_ID,
    user_id: "00000000-0000-4000-8000-000000000012",
    grant_date: "2024-01-01",
    vesting_start_date: "2024-01-01",
    signature_date: null,
    shares: 200,
    equity_type: "BSPCE",
    strike_price: 1,
    subscription_price: 0,
    status: "signed",
    grant_reference: "BSPCE 2024-1",
    cliff_months: null,
    vesting_months: null,
    vesting_yearly_pct: null,
    termination_date: null,
    cancelled_at: null,
    source_document: "grant letter",
    change_reason: null,
    verified_at: "2024-01-02T00:00:00Z",
    updated_by: null,
    created_at: "2024-01-02T00:00:00Z",
    updated_at: "2024-01-02T00:00:00Z",
    approved_by: null,
    changed_via: null,
    document_id: null,
    exercised_shares: 0,
    exercise_date: null,
    exercise_price: null,
    lapsed_shares: 0,
    lapsed_date: null,
    pending_exercise_shares: 0,
    pending_exercise_date: null,
    pending_exercise_note: null,
    ...overrides,
  };
}

const provenance = {
  source_document: "Exercise commitment, email 2026-03-01",
  reason: "Holder committed to exercise; proof follows.",
};

describe("set_pending_exercise schema", () => {
  it("is a write tool with a closed schema and the same provenance requirements", () => {
    const tool = findTool("set_pending_exercise");
    expect(tool).toBeDefined();
    expect(TOOLS.some((t) => t.name === "set_pending_exercise")).toBe(true);
    expect(tool!.scope).toBe("write");
    const schema = tool!.inputSchema as {
      additionalProperties: boolean;
      required: string[];
      properties: Record<string, unknown>;
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(expect.arrayContaining(["grant_id", "pending_shares", "reason"]));
    // source_document OR document_id: the handler enforces one of them, so neither is schema-required.
    expect(schema.required).not.toContain("source_document");
    expect(schema.properties).toHaveProperty("source_document");
    expect(schema.properties).toHaveProperty("document_id");
    expect(schema.properties).toHaveProperty("expected_date");
    expect(schema.properties).toHaveProperty("note");
    const exercise = findTool("record_exercise")!.inputSchema as { additionalProperties: boolean };
    expect(exercise.additionalProperties).toBe(false);
    expect(findTool("record_exercise")!.description).toMatch(/clears a pending exercise/i);
  });
});

describe("set_pending_exercise dry run", () => {
  beforeEach(() => {
    grantBox.row = grant();
  });

  it("rejects a write with no source document before it reads the grant", async () => {
    grantBox.row = null;
    await expect(
      previewTool(
        "set_pending_exercise",
        { grant_id: GRANT_ID, pending_shares: 80, reason: "because" },
        { agent }
      )
    ).rejects.toBeInstanceOf(ToolError);
  });

  it("stages the pending shares, date and note for approval", async () => {
    const preview = await previewTool(
      "set_pending_exercise",
      {
        grant_id: GRANT_ID,
        pending_shares: 80,
        expected_date: "2026-04-01",
        note: "form signed, payment to follow",
        ...provenance,
      },
      { agent }
    );
    expect(preview.entity).toBe("allocations");
    expect(preview.entityId).toBe(GRANT_ID);
    expect(preview.after).toEqual({
      pending_exercise_shares: 80,
      pending_exercise_date: "2026-04-01",
      pending_exercise_note: "form signed, payment to follow",
    });
    expect(preview.summary).toMatch(/80 shares pending exercise/);
    expect(preview.warnings ?? []).toEqual([]);
  });

  it("warns when the commitment is larger than the shares vested on the expected date", async () => {
    // Default vesting: 25% at the 12-month cliff. 200 shares -> 50 vested on 2025-01-01.
    const preview = await previewTool(
      "set_pending_exercise",
      { grant_id: GRANT_ID, pending_shares: 80, expected_date: "2025-01-01", ...provenance },
      { agent }
    );
    expect(preview.warnings?.[0]).toMatch(/only 50 were vested/);
  });

  it("keeps an omitted date when the share count changes", async () => {
    grantBox.row = grant({
      pending_exercise_shares: 80,
      pending_exercise_date: "2026-04-01",
      pending_exercise_note: "waiting",
    });
    const preview = await previewTool(
      "set_pending_exercise",
      { grant_id: GRANT_ID, pending_shares: 40, ...provenance },
      { agent }
    );
    expect(preview.after).toMatchObject({
      pending_exercise_shares: 40,
      pending_exercise_date: "2026-04-01",
      pending_exercise_note: "waiting",
    });
  });

  it("clears the commitment with pending_shares 0", async () => {
    grantBox.row = grant({
      pending_exercise_shares: 80,
      pending_exercise_date: "2026-04-01",
      pending_exercise_note: "waiting",
    });
    const preview = await previewTool(
      "set_pending_exercise",
      { grant_id: GRANT_ID, pending_shares: 0, ...provenance },
      { agent }
    );
    expect(preview.summary).toMatch(/Clear the pending exercise/);
    expect(preview.after).toEqual({
      pending_exercise_shares: 0,
      pending_exercise_date: null,
      pending_exercise_note: null,
    });
  });

  it("reports no change when the grant is already in that state", async () => {
    const preview = await previewTool(
      "set_pending_exercise",
      { grant_id: GRANT_ID, pending_shares: 0, ...provenance },
      { agent }
    );
    expect(preview.summary).toBe("No change needed");
  });

  it("refuses a date on a cleared commitment and a count past the grant", async () => {
    await expect(
      previewTool(
        "set_pending_exercise",
        { grant_id: GRANT_ID, pending_shares: 0, expected_date: "2026-04-01", ...provenance },
        { agent }
      )
    ).rejects.toThrow(/expected_date/);
    await expect(
      previewTool(
        "set_pending_exercise",
        { grant_id: GRANT_ID, pending_shares: 201, ...provenance },
        { agent }
      )
    ).rejects.toThrow(/still outstanding/);
  });

  it("refuses a cancelled grant", async () => {
    grantBox.row = grant({ cancelled_at: "2026-01-01" });
    await expect(
      previewTool(
        "set_pending_exercise",
        { grant_id: GRANT_ID, pending_shares: 10, ...provenance },
        { agent }
      )
    ).rejects.toThrow(/cancelled/);
  });
});

describe("record_exercise clears a pending exercise", () => {
  beforeEach(() => {
    grantBox.row = grant({
      pending_exercise_shares: 80,
      pending_exercise_date: "2026-04-01",
      pending_exercise_note: "waiting on the wire",
    });
  });

  it("drops the pending columns when exercised shares are recorded", async () => {
    const preview = await previewTool(
      "record_exercise",
      {
        grant_id: GRANT_ID,
        exercised_shares: 80,
        exercise_date: "2026-04-01",
        lapsed_shares: 120,
        lapsed_date: "2026-04-01",
        ...provenance,
      },
      { agent }
    );
    expect(preview.summary).toMatch(/pending exercise cleared/);
    expect(preview.after).toMatchObject({
      exercised_shares: 80,
      lapsed_shares: 120,
      pending_exercise_shares: 0,
      pending_exercise_date: null,
      pending_exercise_note: null,
    });
  });

  it("leaves the commitment in place on a lapse that still fits", async () => {
    const preview = await previewTool(
      "record_exercise",
      { grant_id: GRANT_ID, lapsed_shares: 100, lapsed_date: "2026-06-01", ...provenance },
      { agent }
    );
    expect(preview.after).toMatchObject({
      lapsed_shares: 100,
      pending_exercise_shares: 80,
      pending_exercise_date: "2026-04-01",
    });
  });

  it("refuses a lapse that no longer leaves room for the commitment", async () => {
    await expect(
      previewTool(
        "record_exercise",
        { grant_id: GRANT_ID, lapsed_shares: 150, lapsed_date: "2026-06-01", ...provenance },
        { agent }
      )
    ).rejects.toThrow(/set_pending_exercise/);
  });
});
