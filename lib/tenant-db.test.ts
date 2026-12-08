import { describe, expect, it, vi } from "vitest";

// A fake service-role client that records every builder call, so we can assert what tenantDb sends.
const calls: { table: string; op: string; args: unknown[] }[] = [];
const storageCalls: { op: string; args: unknown[] }[] = [];

function builder(table: string) {
  const b: Record<string, unknown> = {};
  const rec = (op: string) => (...args: unknown[]) => {
    calls.push({ table, op, args });
    return b;
  };
  for (const op of ["select", "insert", "update", "upsert", "delete", "eq", "is", "order"]) b[op] = rec(op);
  return b;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (t: string) => builder(t),
    rpc: async () => ({ data: true, error: null }),
    storage: {
      from: () => ({
        upload: async (...a: unknown[]) => (storageCalls.push({ op: "upload", args: a }), { error: null }),
        download: async (...a: unknown[]) => (storageCalls.push({ op: "download", args: a }), { data: null, error: null }),
        createSignedUploadUrl: async (...a: unknown[]) => (storageCalls.push({ op: "upload-url", args: a }), { data: null, error: null }),
        createSignedUrl: async (...a: unknown[]) => (storageCalls.push({ op: "signed", args: a }), { data: null, error: null }),
        list: async (...a: unknown[]) => (storageCalls.push({ op: "list", args: a }), { data: [], error: null }),
        remove: async (...a: unknown[]) => (storageCalls.push({ op: "remove", args: a }), { data: [], error: null }),
      }),
    },
  }),
}));

import { TenantError, tenantDb } from "./tenant-db";

const A = "aaaa0000-0000-4000-8000-00000000000a";
const B = "bbbb0000-0000-4000-8000-00000000000b";

describe("tenantDb", () => {
  it("refuses a missing or malformed company id", () => {
    expect(() => tenantDb("")).toThrow(TenantError);
    expect(() => tenantDb("acme")).toThrow(TenantError);
  });

  it("pins select, update and delete to the company", () => {
    calls.length = 0;
    const db = tenantDb(A);
    db.from("allocations").select("*");
    db.from("allocations").update({ shares: 1 });
    db.from("pending_changes").delete();
    const eqs = calls.filter((c) => c.op === "eq");
    expect(eqs).toHaveLength(3);
    for (const e of eqs) expect(e.args).toEqual(["company_id", A]);
  });

  it("stamps the company on every inserted row", () => {
    calls.length = 0;
    tenantDb(A).from("documents").insert([{ title: "x" }, { title: "y" }] as never);
    const ins = calls.find((c) => c.op === "insert")!;
    // Rows of an encrypted table get their id from the app (the ciphertexts are bound to it).
    expect(ins.args[0]).toEqual([
      { title: "x", company_id: A, id: expect.any(String) },
      { title: "y", company_id: A, id: expect.any(String) },
    ]);
  });

  it("refuses to write a row of another company", () => {
    const db = tenantDb(A);
    expect(() => db.from("allocations").insert({ company_id: B } as never)).toThrow(TenantError);
    expect(() => db.from("allocations").upsert({ company_id: B } as never)).toThrow(TenantError);
    expect(() => db.from("allocations").update({ company_id: B } as never)).toThrow(TenantError);
  });

  it("only accepts tenant tables", () => {
    expect(() => tenantDb(A).from("profiles" as never)).toThrow(TenantError);
    expect(() => tenantDb(A).from("companies" as never)).toThrow(TenantError);
  });

  it("keeps storage inside the company prefix", async () => {
    const db = tenantDb(A);
    expect(db.storage.path("grant_letters/x.pdf")).toBe(`${A}/grant_letters/x.pdf`);
    expect(() => db.storage.download("b", `${B}/grant_letters/x.pdf`)).toThrow(TenantError);
    expect(() => db.storage.upload("b", `${A}/../${B}/x.pdf`, new Uint8Array([1]), { contentType: "x" })).toThrow(TenantError);
    expect(() => db.storage.createSignedUploadUrl("b", "grant_letters/x.pdf")).toThrow(TenantError);
    expect(() => db.storage.signedUrlForRow("b", { company_id: B, storage_path: "x" }, 60, "x")).toThrow(TenantError);
    await db.storage.download("b", `${A}/grant_letters/x.pdf`);
    expect(storageCalls.at(-1)).toEqual({ op: "download", args: [`${A}/grant_letters/x.pdf`] });
  });

  it("removes staged uploads of this company only, never a document's file (N3)", async () => {
    const db = tenantDb(A);
    const sha = "a".repeat(64);
    await db.storage.removeStaged("b", [`${A}/staging/${sha}.csv`]);
    expect(storageCalls.at(-1)).toEqual({ op: "remove", args: [[`${A}/staging/${sha}.csv`]] });
    for (const bad of [
      `${B}/staging/${sha}.csv`,
      `${A}/import_source/1/x.csv`,
      `${A}/register/1/x.csv`,
      `${A}/staging/sub/x.csv`,
      `${A}/staging/../register/x.csv`,
      `${A}/staging/`,
    ])
      expect(() => db.storage.removeStaged("b", [`${A}/staging/${sha}.csv`, bad]), bad).toThrow(TenantError);
    expect(() => db.storage.list("b", `${B}/staging`, { limit: 10, offset: 0 })).toThrow(TenantError);
  });
});
