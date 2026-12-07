import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentIdentity } from "./auth";

// The knowledge base tools must never open a database client. Any call fails the test.
const { dbCalls } = vi.hoisted(() => ({ dbCalls: { count: 0 } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    dbCalls.count++;
    throw new Error("knowledge tools must not touch Supabase");
  },
}));

import { findTool, runTool, ToolError } from "./tools";
import { DEFAULT_CAVEATS, KNOWLEDGE_TOOLS } from "./knowledge";

const agent: AgentIdentity = {
  id: "token-1",
  companyId: "00000000-0000-4000-8000-0000000000c1",
  name: "test-bot",
  scopes: ["read"],
  mode: "approval",
  actor: "agent:test-bot",
  via: "api",
  clientName: null,
};

const fetchMock = vi.fn();

function ok(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function calledUrl(): URL {
  return new URL(fetchMock.mock.calls.at(-1)![0] as string);
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  dbCalls.count = 0;
  delete process.env.KB_URL;
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(dbCalls.count).toBe(0);
});

describe("knowledge tool definitions", () => {
  it("are read tools with closed schemas that say they are not advice", () => {
    expect(KNOWLEDGE_TOOLS.map((t) => t.name)).toEqual(["search_knowledge", "get_rules", "get_benchmarks"]);
    for (const t of KNOWLEDGE_TOOLS) {
      expect(findTool(t.name)).toBe(t);
      expect(t.scope).toBe("read");
      expect(t.external).toBe(true);
      expect((t.inputSchema as { additionalProperties: boolean }).additionalProperties).toBe(false);
      expect(t.description).toMatch(/not legal or tax advice/);
      expect(t.description).toMatch(/opencaptable\.dev/);
    }
  });
});

describe("search_knowledge", () => {
  it("builds the query and returns items with caveats", async () => {
    const items = [
      {
        id: "r1",
        title: "BSPCE guide",
        publisher: "BPI",
        url: "https://example.org/bspce",
        format: "guide",
        audience: "employee",
        geo: "France",
        language: "fr",
        year: 2025,
        topics: ["bspce"],
        note: "",
        status: "verified",
        must_read: true,
        vendor: false,
      },
    ];
    fetchMock.mockResolvedValue(ok({ table: "resources", count: 1, caveats: ["Not legal or tax advice."], items }));

    const result = (await runTool(
      "search_knowledge",
      { q: "bspce tax", geo: "France", audience: "employee", format: "guide", limit: 5 },
      { agent }
    )) as { caveats: string[]; items: unknown[]; count: number; table: string };

    const url = calledUrl();
    expect(url.origin + url.pathname).toBe("https://opencaptable.dev/api/kb/resources");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: "bspce tax",
      geo: "France",
      audience: "employee",
      format: "guide",
      limit: "5",
    });
    const init = fetchMock.mock.calls[0][1] as RequestInit & { next?: { revalidate?: number } };
    expect(init.next?.revalidate).toBe(3600);
    expect(init.signal).toBeInstanceOf(AbortSignal);

    expect(result.table).toBe("resources");
    expect(result.count).toBe(1);
    expect(result.items).toEqual(items);
    expect(result.caveats).toEqual(["Not legal or tax advice."]);
  });

  it("defaults limit to 10, leaves empty filters out and honours KB_URL", async () => {
    process.env.KB_URL = "https://kb.example.test/";
    fetchMock.mockResolvedValue(ok({ table: "resources", count: 0, caveats: [], items: [] }));
    const result = (await runTool("search_knowledge", { q: "vesting" }, { agent })) as { caveats: string[] };
    const url = calledUrl();
    expect(url.origin + url.pathname).toBe("https://kb.example.test/api/kb/resources");
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: "vesting", limit: "10" });
    // Empty caveats from the site: the defaults are added so a result never lacks them.
    expect(result.caveats).toEqual(DEFAULT_CAVEATS);
  });

  it("validates arguments before calling the site", async () => {
    await expect(runTool("search_knowledge", {}, { agent })).rejects.toThrow(/q is required/);
    await expect(runTool("search_knowledge", { q: "x", limit: 51 }, { agent })).rejects.toThrow(/between 1 and 50/);
    await expect(runTool("search_knowledge", { q: "x", geo: "Mars" }, { agent })).rejects.toThrow(/geo must be one of/);
    await expect(runTool("search_knowledge", { q: "x", company_id: "c1" }, { agent })).rejects.toThrow(/Unknown argument/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("get_rules", () => {
  it("requires geo US or France and passes topic", async () => {
    fetchMock.mockResolvedValue(ok({ table: "rules", count: 0, caveats: ["c"], items: [] }));
    await runTool("get_rules", { geo: "US", topic: "83(b)" }, { agent });
    const url = calledUrl();
    expect(url.pathname).toBe("/api/kb/rules");
    expect(Object.fromEntries(url.searchParams)).toEqual({ geo: "US", topic: "83(b)" });

    await expect(runTool("get_rules", {}, { agent })).rejects.toThrow(/geo is required/);
    await expect(runTool("get_rules", { geo: "Europe" }, { agent })).rejects.toThrow(/US, France/);
  });
});

describe("get_benchmarks", () => {
  it("sends metric as q", async () => {
    fetchMock.mockResolvedValue(ok({ table: "benchmarks", count: 0, caveats: ["c"], items: [] }));
    await runTool("get_benchmarks", { metric: "pool", geo: "Europe" }, { agent });
    const url = calledUrl();
    expect(url.pathname).toBe("/api/kb/benchmarks");
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: "pool", geo: "Europe" });
  });
});

describe("knowledge base down", () => {
  it("turns a network error into a readable unavailable error with caveats", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const err = (await runTool("get_rules", { geo: "France" }, { agent }).catch((e) => e)) as ToolError;
    expect(err).toBeInstanceOf(ToolError);
    expect(err.code).toBe("unavailable");
    expect(err.message).toMatch(/knowledge base at https:\/\/opencaptable\.dev is not available/);
    expect(err.details).toEqual({ caveats: DEFAULT_CAVEATS });
  });

  it("reports a timeout", async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
    await expect(runTool("get_benchmarks", {}, { agent })).rejects.toThrow(/no answer within 5s/);
  });

  it("reports a 5xx or a body that is not the contract", async () => {
    fetchMock.mockResolvedValueOnce(new Response("oops", { status: 502 }));
    await expect(runTool("get_benchmarks", {}, { agent })).rejects.toThrow(/HTTP 502/);
    fetchMock.mockResolvedValueOnce(ok({ hello: "world" }));
    await expect(runTool("get_benchmarks", {}, { agent })).rejects.toThrow(/unexpected response/);
  });
});

describe("scope", () => {
  it("still needs the read scope", async () => {
    const writeOnly = { ...agent, scopes: ["write" as const] };
    await expect(runTool("search_knowledge", { q: "x" }, { agent: writeOnly })).rejects.toThrow(/lacks the 'read' scope/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
