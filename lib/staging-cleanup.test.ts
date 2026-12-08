import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantDb } from "@/lib/tenant-db";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

import { STAGING_MAX_AGE_DAYS, cleanupCompanyStaging, staleStagedObjects } from "./staging-cleanup.server";
import { cronAuthorized } from "./cron-auth";

const NOW = new Date("2026-12-08T04:30:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86400000).toISOString();
const h = (c: string) => c.repeat(64);

describe("staleStagedObjects (N3)", () => {
  it("deletes only staged files older than 30 days that never became a document", () => {
    const objects = [
      { name: `${h("a")}.csv`, updated_at: daysAgo(31) }, // abandoned: deleted
      { name: `${h("b")}.xlsx`, updated_at: daysAgo(29) }, // recent: kept
      { name: `${h("c")}.pdf`, updated_at: daysAgo(90) }, // became a document: kept
      { name: "notes.txt", updated_at: daysAgo(400) }, // not a staging handle: kept
      { name: `${h("d")}.csv`, updated_at: null, created_at: null }, // no date: kept
      { name: `${h("e")}.csv`, updated_at: null, created_at: daysAgo(45) }, // created date used
    ];
    expect(staleStagedObjects(objects, new Set([h("c")]), NOW)).toEqual([`${h("a")}.csv`, `${h("e")}.csv`]);
    expect(STAGING_MAX_AGE_DAYS).toBe(30);
  });
});

describe("cleanupCompanyStaging", () => {
  const C = "00000000-0000-4000-8000-0000000000c1";
  let removed: string[][];
  let docsError: unknown;
  const db = (objects: { name: string; updated_at: string }[], docHashes: string[]) =>
    ({
      companyId: C,
      from: () => ({
        select: () => ({ in: async () => ({ data: docsError ? null : docHashes.map((sha256) => ({ sha256 })), error: docsError }) }),
      }),
      storage: {
        path: (r: string) => `${C}/${r}`,
        list: async (_b: string, folder: string) => {
          expect(folder).toBe(`${C}/staging`);
          return { data: objects, error: null };
        },
        removeStaged: async (_b: string, paths: string[]) => (removed.push(paths), { data: [], error: null }),
      },
    }) as unknown as TenantDb;

  beforeEach(() => {
    removed = [];
    docsError = null;
  });

  it("removes the stale staged objects under the company's staging prefix", async () => {
    const n = await cleanupCompanyStaging(db([{ name: `${h("a")}.csv`, updated_at: daysAgo(40) }, { name: `${h("b")}.csv`, updated_at: daysAgo(40) }], [h("b")]), NOW);
    expect(n).toBe(1);
    expect(removed).toEqual([[`${C}/staging/${h("a")}.csv`]]);
  });

  it("deletes nothing when the documents cannot be read", async () => {
    docsError = { message: "down" };
    await expect(cleanupCompanyStaging(db([{ name: `${h("a")}.csv`, updated_at: daysAgo(40) }], []), NOW)).rejects.toThrow();
    expect(removed).toEqual([]);
  });
});

describe("cronAuthorized", () => {
  it("needs the exact bearer secret", () => {
    expect(cronAuthorized("Bearer s3cret", "s3cret")).toBe(true);
    expect(cronAuthorized("Bearer s3cret", " s3cret\n")).toBe(true);
    expect(cronAuthorized("Bearer wrong", "s3cret")).toBe(false);
    expect(cronAuthorized("s3cret", "s3cret")).toBe(false);
    expect(cronAuthorized(null, "s3cret")).toBe(false);
    expect(cronAuthorized("Bearer ", "")).toBe(false);
    expect(cronAuthorized("Bearer undefined", undefined)).toBe(false);
  });
});
