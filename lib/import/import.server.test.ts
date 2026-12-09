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
    pending_changes: [] as Record<string, unknown>[],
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
    state.pending_changes.push({ status: "pending", tool: "import_grant", args, document_id: args.document_id, expires_at: new Date(Date.now() + 86400000).toISOString() });
    return { status: "pending_approval", change_id: `chg-${state.proposed.length}`, summary: `grant to ${args.email}` };
  },
}));

import { checkRows, draftRows, parseStagingHandle, readStagedFile, sheetRows, stageImportFile, storeImportFile } from "./import.server";
import { normalizeRow } from "./columns";

function fakeDb(companyId = "00000000-0000-4000-8000-0000000000c1"): TenantDb {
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
    companyId,
    from: table,
    storage: {
      path: (rest: string) => `${companyId}/${rest}`,
      upload: async (_bucket: string, path: string, body: Uint8Array) => {
        if (!path.startsWith(`${companyId}/`)) throw new Error("outside the company");
        state.files.set(path, body);
        return { data: { path }, error: null };
      },
      download: async (_bucket: string, path: string) => {
        const b = state.files.get(path);
        return b ? { data: new Blob([new Uint8Array(b)]), error: null } : { data: null, error: { message: "nope" } };
      },
    },
  } as unknown as TenantDb;
}

const imp = () => ({ db: fakeDb(), actor: "admin:test@acme.test", via: "onboarding" });
const csv = (lines: string[]) => new TextEncoder().encode(lines.join("\n"));
const HEADER = "Name,Email,Shares,Type,Grant date,Strike,Vesting (months),Cliff,Vesting schedule,Subscription price";

beforeEach(() => {
  state.documents = [];
  state.files = new Map();
  state.members = [];
  state.allocations = [];
  state.stored = 0;
  state.proposed = [];
  state.pending_changes = [];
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
    await expect(sheetRows(fakeDb(), { fileName: "big.csv", bytes: csv(lines) }, {})).rejects.toThrow("This file has 812 rows, the limit is 500 per import: split the file.");
  });

  it("accepts exactly 500 rows", async () => {
    const lines = [HEADER, ...Array.from({ length: 500 }, (_, i) => `P${i},p${i}@acme.test,10,BSPCE,2025-01-01,1,48,12,`)];
    const r = await sheetRows(fakeDb(), { fileName: "ok.csv", bytes: csv(lines) }, {});
    expect(r.rows).toHaveLength(500);
    expect(r.totals.valid).toBe(500);
  });
});

describe("preview = drafts (QA #3, #4, #18)", () => {
  const FILE = [
    HEADER,
    "Alice,alice@acme.test,3000,BSPCE,2025-01-01,0.5,48,12,10/20/30/40",
    "Bob,bob@acme.test,1000,BSA,2025-03-01,0.5,24,0,,0.1",
    "Bob,bob@acme.test,1000,BSA,2025-03-01,0.5,24,0,,0.1",
    "Chloe,chloe@acme.test,200,SO,2024-01-01,,48,12,",
    "Dan,dan@acme.test,50,BSPCE,2025-01-01,0.5,12,24,",
    "Total,,4250,,,,,,",
  ];

  it("every row that would fail is a problem in the preview, and the draft step creates exactly the valid rows", async () => {
    state.members = [{ user_id: "u-chloe", email: "chloe@acme.test" }];
    state.allocations = [{ id: "g1", user_id: "u-chloe", equity_type: "SO", shares: 200, grant_date: "2024-01-01", cancelled_at: null }];
    const r = await sheetRows(fakeDb(), { fileName: "captable.csv", bytes: csv(FILE) }, {});
    const doc = await storeImportFile(imp(), "captable.csv", csv(FILE));
    const byLine = Object.fromEntries(r.rows.map((x) => [x.line, x.problems.join("; ")]));
    expect(byLine[2]).toBe("");
    expect(byLine[3]).toBe(""); // 24-month BSA
    expect(byLine[4]).toMatch(/duplicate of line 3/);
    expect(byLine[5]).toMatch(/already has an active grant of 200 SO/);
    expect(byLine[6]).toMatch(/cliff_months \(24\) cannot exceed vesting_months \(12\)/);
    expect(r.totals.valid).toBe(2);
    expect(r.totals.declaredTotal).toBe(4250);
    expect(r.totals.matches).toBe(false);

    const d = await draftRows(imp(), doc, r.rows, r.totals);
    expect(d.drafted.map((x) => x.line)).toEqual([2, 3]);
    expect(d.skipped.map((x) => x.line)).toEqual([4, 5, 6]);
    expect(state.proposed[0]).toMatchObject({ vesting_months: 48, vesting_yearly_pct: [10, 20, 30, 40] });
    expect(state.proposed[1]).toMatchObject({ vesting_months: 24, vesting_yearly_pct: [50, 50], subscription_price: 0.1 });
  });

  it("reviewed PDF rows go through the same checks", async () => {
    const rows = [normalizeRow(1, (f) => ({ email: "x@acme.test", full_name: "X", shares: 10, equity_type: "BSA", grant_date: "2025-01-01", vesting_months: 24, cliff_months: 0, subscription_price: 0.1 } as Record<string, unknown>)[f], { equityType: null })];
    const r = await checkRows(fakeDb(), rows, null, null);
    expect(r.rows[0].problems).toEqual([]);
    expect(r.strikeNote).toBeNull();
  });

  it("PDF extraction: the instrument label as written decides, so an ABSA the model called BSA is held for review", async () => {
    const { rowsFromExtraction } = await import("./import.server");
    const base = { holder_email: "y@acme.test", holder_name: "Y", shares: 5, grant_date: "2025-02-01", strike_price: 1, vesting_start_date: null, cliff_months: null, vesting_months: null, grant_reference: null, subscription_price: null };
    const rows = rowsFromExtraction([
      { ...base, equity_type: "BSA", instrument_label: "ABSA 2024" },
      { ...base, equity_type: "BSA", instrument_label: "BSA AIR" },
      { ...base, equity_type: "BSPCE", instrument_label: "BSPCE 2025-1" },
      { ...base, equity_type: "SO", instrument_label: null },
    ]);
    expect(rows.map((r) => r.equity_type)).toEqual([null, null, "BSPCE", "SO"]);
    expect(rows[0].problems.join(" ")).toMatch(/ABSA .*needs review/);
    expect(rows[1].problems.join(" ")).toMatch(/BSA AIR .*needs review/);
  });
});

describe("staging: the preview stores no document (QA #17, round 2)", () => {
  const bytes = csv([HEADER, "Alice,alice@acme.test,100,BSPCE,2025-01-01,1,48,12,"]);

  it("keeps the upload under <company>/staging/<sha256>.<ext> without a documents row", async () => {
    const db = fakeDb();
    const handle = await stageImportFile(db, "Cap Table.CSV", bytes);
    expect(handle).toMatch(/^[0-9a-f]{64}\.csv$/);
    expect([...state.files.keys()]).toEqual([`${db.companyId}/staging/${handle}`]);
    expect(state.documents).toHaveLength(0);
    expect(state.stored).toBe(0);
    expect(await readStagedFile(db, handle)).toEqual(bytes);
    // Same bytes, same handle.
    expect(await stageImportFile(db, "other-name.csv", bytes)).toBe(handle);
  });

  it("resolves a handle within the caller's company only: another company gets a 404", async () => {
    const handle = await stageImportFile(fakeDb(), "captable.csv", bytes);
    const other = fakeDb("00000000-0000-4000-8000-0000000000c2");
    await expect(readStagedFile(other, handle)).rejects.toMatchObject({ status: 404 });
  });

  it("refuses handles that are not <sha256>.<ext>", async () => {
    for (const bad of ["../x.csv", "abc.csv", `${"a".repeat(64)}.exe`, `${"a".repeat(64)}.csv/..`, 42, null])
      expect(parseStagingHandle(bad)).toBeNull();
    await expect(readStagedFile(fakeDb(), "../../etc.csv")).rejects.toMatchObject({ status: 404 });
  });

  it("drafting registers the staged file once (sha256 dedupe) and the drafts cite the name just uploaded", async () => {
    const first = await storeImportFile(imp(), "january.csv", bytes);
    const again = await storeImportFile(imp(), "renamed.csv", bytes);
    expect(again.id).toBe(first.id);
    const r = await sheetRows(fakeDb(), { fileName: "renamed.csv", bytes }, {});
    await draftRows(imp(), { id: again.id, file_name: "renamed.csv" }, r.rows, r.totals);
    expect(state.proposed[0]).toMatchObject({ document_id: first.id, reason: "Imported from renamed.csv, line 2" });
  });
});

describe("the same file imported twice (R2-3)", () => {
  const FILE = [HEADER, "Alice,alice@acme.test,3000,BSPCE,2025-01-01,0.5,48,12,", "Bob,bob@acme.test,1000,BSA,2025-03-01,0.5,24,0,,0.1"];

  async function importOnce(name: string, bytes: Uint8Array) {
    const r = await sheetRows(fakeDb(), { fileName: name, bytes }, {});
    const doc = await storeImportFile(imp(), name, bytes);
    return { r, d: await draftRows(imp(), { id: doc.id, file_name: name }, r.rows, r.totals) };
  }

  it("a second import of the same bytes under another name drafts nothing and says why", async () => {
    const bytes = csv(FILE);
    const first = await importOnce("january.csv", bytes);
    expect(first.d.drafted).toHaveLength(2);
    expect(first.r.totals.alreadyDrafted).toBe(0);

    const second = await importOnce("january (1).csv", bytes);
    expect(second.r.totals).toMatchObject({ valid: 0, alreadyDrafted: 2 });
    expect(second.r.rows.every((x) => x.problems[0].startsWith("already drafted: this file was imported before"))).toBe(true);
    expect(second.d.drafted).toHaveLength(0);
    expect(second.d.skipped.map((x) => x.line)).toEqual([2, 3]);
    expect(state.proposed).toHaveLength(2);
  });

  it("a different file with a grant already pending (same holder, type, quantity, date) leaves that row out", async () => {
    await importOnce("january.csv", csv(FILE));
    const other = csv([HEADER, "Alice,alice@acme.test,3000,BSPCE,2025-01-01,0.5,48,12,", "Chloe,chloe@acme.test,10,SO,2025-01-01,0.5,48,12,"]);
    const r = await sheetRows(fakeDb(), { fileName: "february.csv", bytes: other }, {});
    expect(r.rows[0].problems[0]).toMatch(/^already drafted: the same grant/);
    expect(r.rows[1].problems).toEqual([]);
    expect(r.totals).toMatchObject({ valid: 1, alreadyDrafted: 1 });
  });

  it("decided or expired drafts do not block a new import", async () => {
    await importOnce("january.csv", csv(FILE));
    state.pending_changes[0].status = "rejected";
    state.pending_changes[1].expires_at = new Date(Date.now() - 1000).toISOString();
    const r = await sheetRows(fakeDb(), { fileName: "again.csv", bytes: csv(FILE) }, {});
    expect(r.totals).toMatchObject({ valid: 2, alreadyDrafted: 0 });
  });

  it("reviewed PDF rows are checked against pending drafts too", async () => {
    await importOnce("january.csv", csv(FILE));
    const rows = [normalizeRow(1, (f) => ({ email: "Bob@acme.test", full_name: "Bob", shares: 1000, equity_type: "BSA", grant_date: "2025-03-01", strike_price: 0.5, vesting_months: 24, subscription_price: 0.1 } as Record<string, unknown>)[f], { equityType: null })];
    const r = await checkRows(fakeDb(), rows, null, null, null);
    expect(r.rows[0].problems[0]).toMatch(/^already drafted/);
  });
});
