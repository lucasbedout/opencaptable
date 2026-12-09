import { beforeEach, describe, expect, it, vi } from "vitest";

// QA round 2 on admin routes, with the session guard and the company-scoped client replaced by
// fakes: manual grants need a strike (#19 / #43), and the import upload stores no document (#17)
// and always reports the name of the file just uploaded.

type Call = { table: string; op: string; args: unknown[] };
const COMPANY = "aaaa0000-0000-4000-8000-00000000000a";
const { box } = vi.hoisted(() => ({
  box: {
    calls: [] as Call[],
    results: {} as Record<string, unknown>,
    files: new Map<string, Uint8Array>(),
    tiers: false,
    stored: 0,
  },
}));

function fakeDb() {
  return {
    companyId: COMPANY,
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const op of ["select", "insert", "update", "upsert", "delete", "eq", "neq", "is", "not", "in", "gte", "lt", "order", "limit", "range"]) {
        b[op] = (...args: unknown[]) => {
          box.calls.push({ table, op, args });
          return b;
        };
      }
      const result = () => (box.results[table] ?? { data: [], error: null }) as { data: unknown };
      b.maybeSingle = async () => {
        const r = result();
        return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data };
      };
      b.single = b.maybeSingle;
      b.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject);
      return b;
    },
    storage: {
      path: (rest: string) => `${COMPANY}/${rest}`,
      upload: async (_bucket: string, path: string, body: Uint8Array) => {
        box.files.set(path, body);
        return { data: { path }, error: null };
      },
      download: async (_bucket: string, path: string) => {
        const f = box.files.get(path);
        return f ? { data: new Blob([new Uint8Array(f)]), error: null } : { data: null, error: { message: "Object not found" } };
      },
    },
  };
}

vi.mock("@/lib/tenant", () => ({
  requireCompany: async () => ({
    ctx: { companyId: COMPANY, role: "owner", adminRole: true, mfaRequired: false, mfaEnrolled: true, user: { id: "u-owner" }, actor: "admin:owner@acme.test", db: fakeDb() },
  }),
}));
vi.mock("@/lib/rate-limit.server", () => ({ rateLimit: async () => true }));
vi.mock("@/lib/onboarding-events.server", () => ({ recordOnboardingEvent: async () => {}, companyStepSeen: async () => true }));
vi.mock("@/lib/company-facts.server", async () => {
  const { defaultCompanyFacts } = await import("@/lib/default-facts");
  return {
    getCompanyFacts: async () =>
      box.tiers
        ? {
            ...defaultCompanyFacts(),
            strikeTiers: [
              { beforeDate: "2025-06-01", strikePrice: 0.5, roundName: "Seed" },
              { beforeDate: null, strikePrice: 1.2, roundName: "Series A" },
            ],
            provenance: { strike_tiers: { effectiveDate: "2025-01-01", sourceDocument: "board", createdBy: "admin:x" } },
          }
        : defaultCompanyFacts(),
  };
});
vi.mock("@/lib/documents.server", async (orig) => {
  const real = await orig<typeof import("@/lib/documents.server")>();
  return {
    ...real,
    storeDocument: async () => {
      box.stored += 1;
      return { id: "doc-1" };
    },
  };
});
vi.mock("@/lib/agent/approvals", () => ({ MAX_PENDING_WITH_IMPORT: 500, proposeChange: async () => ({}) }));
vi.mock("@/lib/agent/tools", () => ({ ToolError: class ToolError extends Error {} }));

import * as allocationsRoute from "@/app/api/admin/allocations/route";
import * as uploadRoute from "@/app/api/onboarding/upload/route";
import * as importRoute from "@/app/api/onboarding/import/route";

const HOLDER = "22222222-2222-4222-8222-222222222222";
const post = (url: string, body: unknown) =>
  new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const inserted = (table: string) => box.calls.filter((c) => c.table === table && c.op === "insert").map((c) => c.args[0] as Record<string, unknown>);

beforeEach(() => {
  box.calls = [];
  box.results = { company_members: { data: [{ user_id: HOLDER }], error: null }, allocations: { data: { id: "g1" }, error: null } };
  box.files = new Map();
  box.tiers = false;
  box.stored = 0;
});

describe("manual grant strike (#19 / #43)", () => {
  const grant = (extra: Record<string, unknown>) =>
    allocationsRoute.POST(post("http://x/api/admin/allocations", { userId: HOLDER, grantDate: "2025-03-01", shares: 100, equityType: "BSPCE", vesting: { template: "standard_4y_1y_cliff" }, ...extra }));

  it("refuses an empty strike without strike tiers, and a strike of 0 always", async () => {
    for (const strikePrice of [undefined, 0, "0", ""]) {
      const r = await grant({ strikePrice });
      expect(r.status, String(strikePrice)).toBe(400);
      expect((await r.json()).error).toBe("Strike price required");
    }
    box.tiers = true;
    expect((await grant({ strikePrice: 0 })).status).toBe(400);
    expect(inserted("allocations")).toHaveLength(0);
  });

  it("defaults an empty strike to the tier of the grant date", async () => {
    box.tiers = true;
    expect((await grant({})).status).toBe(200);
    expect((await grant({ grantDate: "2025-09-01" })).status).toBe(200);
    expect(inserted("allocations").map((a) => a.strike_price)).toEqual([0.5, 1.2]);
  });

  it("keeps a strike the admin typed", async () => {
    expect((await grant({ strikePrice: 2.25 })).status).toBe(200);
    expect(inserted("allocations")[0].strike_price).toBe(2.25);
  });
});

describe("import upload stores no document (#17) and shows the uploaded name (new)", () => {
  const CSV = "Name,Email,Shares,Type,Grant date,Strike,Vesting (months),Cliff\nAlice,alice@acme.test,100,BSPCE,2025-01-01,1,48,12\n";
  const upload = (name: string) => {
    const form = new FormData();
    form.append("file", new File([CSV], name, { type: "text/csv" }));
    return uploadRoute.POST(new Request("http://x/api/onboarding/upload", { method: "POST", body: form }));
  };

  it("keeps the bytes in staging, creates no documents row, and returns the new name each time", async () => {
    const a = await (await upload("first.csv")).json();
    const b = await (await upload("second-name.csv")).json();
    expect(a.fileName).toBe("first.csv");
    expect(b.fileName).toBe("second-name.csv");
    expect(a.staging).toMatch(/^[0-9a-f]{64}\.csv$/);
    expect(b.staging).toBe(a.staging);
    expect(a.documentId).toBeUndefined();
    expect([...box.files.keys()]).toEqual([`${COMPANY}/staging/${a.staging}`]);
    expect(box.stored).toBe(0);
    expect(inserted("documents")).toHaveLength(0);
  });

  it("preview reads the staged file and stores nothing; draft registers the document", async () => {
    box.results = { company_members: { data: [], error: null }, allocations: { data: [], error: null } };
    const { staging } = await (await upload("captable.csv")).json();
    const preview = await importRoute.POST(post("http://x/api/onboarding/import", { action: "preview", staging, fileName: "captable.csv" }));
    expect(preview.status).toBe(200);
    expect(box.stored).toBe(0);
    const draft = await importRoute.POST(post("http://x/api/onboarding/import", { action: "draft", staging, fileName: "captable.csv" }));
    expect(draft.status).toBe(200);
    expect(box.stored).toBe(1);
  });

  it("a handle that is not staged in this company is a 404", async () => {
    const r = await importRoute.POST(post("http://x/api/onboarding/import", { action: "preview", staging: `${"a".repeat(64)}.csv`, fileName: "x.csv" }));
    expect(r.status).toBe(404);
    const bad = await importRoute.POST(post("http://x/api/onboarding/import", { action: "preview", staging: "../other/x.csv" }));
    expect(bad.status).toBe(400);
  });
});
