import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantDb } from "@/lib/tenant-db";

// The importer with an in-memory, single-company database: stored files, holders, grants.
const { state } = vi.hoisted(() => ({
  state: {
    documents: [] as Record<string, unknown>[],
    files: new Map<string, Uint8Array>(),
    members: [] as { user_id: string; email: string }[],
    allocations: [] as { id: string; user_id: string; equity_type: string; shares: number; grant_date: string; cancelled_at: string | null }[],
    stored: 0,
    proposed: [] as Record<string, unknown>[],
  },
}));

vi.mock("@/lib/company-facts.server", async () => {
  const { defaultCompanyFacts } = await import("@/lib/default-facts");
  return {
    getCompanyFacts: async () => ({
      ...defaultCompanyFacts(),
      strikeTiers: [{ beforeDate: null, strikePrice: 0.5, roundName: "Seed" }],
      provenance: { strike_tiers: { effectiveDate: "2025-01-01", sourceDocument: "board", createdBy: "admin:t" } },
    }),
  };
});

vi.mock("@/lib/documents.server", async (orig) => {
  const real = await orig<typeof import("@/lib/documents.server")>();
  return {
    ...real,
    storeDocument: async (_db: unknown, input: { bytes: Uint8Array; fileName: string; folder: string; title: string }) => {
      state.stored += 1;
      const doc = {
        id: `00000000-0000-4000-8000-${String(state.stored).padStart(12, "0")}`,
        folder: input.folder,
        title: input.title,
        file_name: input.fileName,
        storage_path: `c1/${input.folder}/${state.stored}/${input.fileName}`,
        sha256: real.sha256Hex(input.bytes),
        superseded_at: null,
        created_at: new Date(Date.now() + state.stored).toISOString(),
      };
      state.documents.push(doc);
      state.files.set(doc.storage_path, input.bytes);
      return doc;
    },
  };
});

vi.mock("@/lib/agent/approvals", () => ({
  MAX_PENDING_WITH_IMPORT: 500,
  proposeChange: async (_name: string, args: Record<string, unknown>) => {
    state.proposed.push(args);
    return { status: "pending_approval", change_id: `chg-${state.proposed.length}`, summary: `grant to ${args.email}` };
  },
}));

import { checkRows, draftRows, sheetRows, storeImportFile } from "./import.server";
import { normalizeRow } from "./columns";

function fakeDb(): TenantDb {
  const table = (name: string) => {
    const filters: [string, unknown][] = [];
    const key = name === "company_members" ? "members" : name;
    const rows = () => (state as unknown as Record<string, Record<string, unknown>[]>)[key] ?? [];
    const result = () => rows().filter((r) => filters.every(([k, v]) => r[k] === v));
    let range: [number, number] | null = null;
    const api: Record<string, unknown> = {
      select: () => api,
      eq: (k: string, v: unknown) => (filters.push([k, v]), api),
      is: (k: string, v: unknown) => (filters.push([k, v]), api),
      order: () => api,
      limit: () => api,
      range: (a: number, b: number) => ((range = [a, b]), api),
      maybeSingle: async () => ({ data: result()[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown) => ok({ data: range ? result().slice(range[0], range[1] + 1) : result(), error: null }),
    };
    return api;
  };
  return {
    companyId: "00000000-0000-4000-8000-0000000000c1",
    from: table,
    storage: {
      download: async (_bucket: string, path: string) => {
        const b = state.files.get(path);
        return b ? { data: new Blob([new Uint8Array(b)]), error: null } : { data: null, error: { message: "nope" } };
      },
    },
  } as unknown as TenantDb;
}

const imp = () => ({ db: fakeDb(), actor: "admin:test@acme.test", via: "onboarding" });
const csv = (lines: string[]) => new TextEncoder().encode(lines.join("\n"));
const HEADER = "Name,Email,Shares,Type,Grant date,Strike,Vesting (months),Cliff,Vesting schedule";

beforeEach(() => {
  state.documents = [];
  state.files = new Map();
  state.members = [];
  state.allocations = [];
  state.stored = 0;
  state.proposed = [];
});

describe("storeImportFile (QA #17)", () => {
  it("stores an import file once, as import_source, and reuses it for the same bytes", async () => {
    const bytes = csv([HEADER, "Alice,alice@acme.test,100,BSPCE,2025-01-01,1,48,12,"]);
    const a = await storeImportFile(imp(), "captable.csv", bytes);
    const b = await storeImportFile(imp(), "captable.csv", bytes);
    expect(a.folder).toBe("import_source");
    expect(b.id).toBe(a.id);
    expect(state.stored).toBe(1);
    const c = await storeImportFile(imp(), "captable.csv", csv([HEADER, "Bob,bob@acme.test,100,BSPCE,2025-01-01,1,48,12,"]));
    expect(c.id).not.toBe(a.id);
    expect(state.stored).toBe(2);
  });
});

describe("row limit (QA #5)", () => {
  it("refuses a file over 500 rows with the count, instead of truncating it", async () => {
    const lines = [HEADER, ...Array.from({ length: 812 }, (_, i) => `P${i},p${i}@acme.test,10,BSPCE,2025-01-01,1,48,12,`)];
    const doc = await storeImportFile(imp(), "big.csv", csv(lines));
    await expect(sheetRows(fakeDb(), doc.id, {})).rejects.toThrow("This file has 812 rows, the limit is 500 per import: split the file.");
  });

  it("accepts exactly 500 rows", async () => {
    const lines = [HEADER, ...Array.from({ length: 500 }, (_, i) => `P${i},p${i}@acme.test,10,BSPCE,2025-01-01,1,48,12,`)];
    const doc = await storeImportFile(imp(), "ok.csv", csv(lines));
    const r = await sheetRows(fakeDb(), doc.id, {});
    expect(r.rows).toHaveLength(500);
    expect(r.totals.valid).toBe(500);
  });
});

describe("preview = drafts (QA #3, #4, #18)", () => {
  const FILE = [
    HEADER,
    "Alice,alice@acme.test,3000,BSPCE,2025-01-01,0.5,48,12,10/20/30/40",
    "Bob,bob@acme.test,1000,BSA,2025-03-01,0.5,24,0,",
    "Bob,bob@acme.test,1000,BSA,2025-03-01,0.5,24,0,",
    "Chloe,chloe@acme.test,200,SO,2024-01-01,,48,12,",
    "Dan,dan@acme.test,50,BSPCE,2025-01-01,0.5,12,24,",
    "Total,,4250,,,,,,",
  ];

  it("every row that would fail is a problem in the preview, and the draft step creates exactly the valid rows", async () => {
    state.members = [{ user_id: "u-chloe", email: "chloe@acme.test" }];
    state.allocations = [{ id: "g1", user_id: "u-chloe", equity_type: "SO", shares: 200, grant_date: "2024-01-01", cancelled_at: null }];
    const doc = await storeImportFile(imp(), "captable.csv", csv(FILE));
    const r = await sheetRows(fakeDb(), doc.id, {});
    const byLine = Object.fromEntries(r.rows.map((x) => [x.line, x.problems.join("; ")]));
    expect(byLine[2]).toBe("");
    expect(byLine[3]).toBe(""); // 24-month BSA
    expect(byLine[4]).toMatch(/duplicate of line 3/);
    expect(byLine[5]).toMatch(/already has an active grant of 200 SO/);
    expect(byLine[6]).toMatch(/cliffMonths cannot exceed totalMonths/);
    expect(r.totals.valid).toBe(2);
    expect(r.totals.declaredTotal).toBe(4250);
    expect(r.totals.matches).toBe(false);

    const d = await draftRows(imp(), doc, r.rows, r.totals);
    expect(d.drafted.map((x) => x.line)).toEqual([2, 3]);
    expect(d.skipped.map((x) => x.line)).toEqual([4, 5, 6]);
    expect(state.proposed[0]).toMatchObject({ vesting_months: 48, vesting_yearly_pct: [10, 20, 30, 40] });
    expect(state.proposed[1]).toMatchObject({ vesting_months: 24, vesting_yearly_pct: [50, 50], subscription_price: 0 });
  });

  it("reviewed PDF rows go through the same checks", async () => {
    const rows = [normalizeRow(1, (f) => ({ email: "x@acme.test", full_name: "X", shares: 10, equity_type: "BSA", grant_date: "2025-01-01", vesting_months: 24 } as Record<string, unknown>)[f], { equityType: null })];
    const r = await checkRows(fakeDb(), rows, null, null);
    expect(r.rows[0].problems).toEqual([]);
    expect(r.strikeNote).toBeNull();
  });
});
