// Knowledge base tools: read-only lookups in the public knowledge base on opencaptable.dev
// (equity rules per country, market benchmarks, curated resources).
//
// They never touch Supabase or company data: runTool runs them outside runInTenant (ToolDef.external),
// and the only thing sent to the knowledge base is the tool's own arguments. They still need a
// valid agent token with the read scope, like every other tool.
//
// API: GET {KB_URL}/api/kb/{resources|rules|benchmarks}?...
//   200 { table, count, caveats: string[], items: [...] }

import type { ToolDef } from "./tools";
import { ToolError } from "./tool-error";

export const DEFAULT_KB_URL = "https://opencaptable.dev";
const TIMEOUT_MS = 5000;
const REVALIDATE_SECONDS = 3600;

/** Shown when the knowledge base sends no caveats (or is down), so a result never lacks them. */
export const DEFAULT_CAVEATS = [
  "Not legal or tax advice. Check with a lawyer or tax advisor before acting on it.",
  "From the public knowledge base on opencaptable.dev. Rules and figures change: check the source and its date.",
];

const GEOS = ["US", "France", "Europe", "Global"] as const;
const RULE_GEOS = ["US", "France"] as const;
const AUDIENCES = ["employee", "founder", "both"] as const;

/** Knowledge base origin, without a trailing slash. */
export function kbUrl(): string {
  const v = (process.env.KB_URL ?? "").replace(/\\n/g, "").trim();
  return (v || DEFAULT_KB_URL).replace(/\/+$/, "");
}

type Args = Record<string, unknown>;

function text(args: Args, key: string, opts: { required?: boolean; max?: number } = {}): string | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") {
    if (opts.required) throw new ToolError(`${key} is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new ToolError(`${key} must be a string`);
  const t = v.trim();
  if (!t) {
    if (opts.required) throw new ToolError(`${key} is required`);
    return undefined;
  }
  if (t.length > (opts.max ?? 200)) throw new ToolError(`${key} is too long (max ${opts.max ?? 200} characters)`);
  return t;
}

function oneOf<T extends string>(args: Args, key: string, values: readonly T[], required = false): T | undefined {
  const v = text(args, key, { required });
  if (v === undefined) return undefined;
  if (!(values as readonly string[]).includes(v)) throw new ToolError(`${key} must be one of ${values.join(", ")}`);
  return v as T;
}

function limitArg(args: Args): number {
  const v = args.limit;
  if (v === undefined || v === null) return 10;
  if (typeof v !== "number" || !Number.isInteger(v)) throw new ToolError("limit must be an integer");
  if (v < 1 || v > 50) throw new ToolError("limit must be between 1 and 50");
  return v;
}

export type KbTable = "resources" | "rules" | "benchmarks";

/** The request URL for a table and its filters. Empty filters are left out. */
export function kbRequestUrl(table: KbTable, params: Record<string, string | number | undefined>): string {
  const url = new URL(`${kbUrl()}/api/kb/${table}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  }
  return url.toString();
}

export interface KbResult {
  source: string;
  table: string;
  count: number;
  caveats: string[];
  items: unknown[];
}

/** GET one table. Unreachable, slow or broken knowledge base: a ToolError the agent can read. */
export async function fetchKb(table: KbTable, params: Record<string, string | number | undefined>): Promise<KbResult> {
  const url = kbRequestUrl(table, params);
  const down = (why: string) =>
    new ToolError(
      `The knowledge base at ${kbUrl()} is not available right now (${why}). Try again later. Nothing else is affected.`,
      "unavailable",
      { caveats: DEFAULT_CAVEATS }
    );

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      next: { revalidate: REVALIDATE_SECONDS },
    });
  } catch (e) {
    const name = (e as { name?: string } | null)?.name;
    throw down(name === "TimeoutError" || name === "AbortError" ? `no answer within ${TIMEOUT_MS / 1000}s` : "network error");
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (!res.ok) {
    if (res.status >= 400 && res.status < 500 && res.status !== 404 && res.status !== 429) {
      const msg = (body as { error?: unknown; message?: unknown } | null)?.message ?? (body as { error?: unknown } | null)?.error;
      throw new ToolError(
        `The knowledge base rejected the query (HTTP ${res.status})${typeof msg === "string" ? `: ${msg}` : ""}`,
        "invalid_input",
        { caveats: DEFAULT_CAVEATS }
      );
    }
    throw down(`HTTP ${res.status}`);
  }

  const data = body as Partial<KbResult> | null;
  if (!data || typeof data !== "object" || !Array.isArray(data.items)) throw down("unexpected response");
  const caveats = Array.isArray(data.caveats) && data.caveats.length > 0 ? data.caveats.map(String) : DEFAULT_CAVEATS;
  return {
    source: url,
    table: typeof data.table === "string" ? data.table : table,
    count: typeof data.count === "number" ? data.count : data.items.length,
    caveats,
    items: data.items,
  };
}

const NOT_ADVICE =
  "Results come from the public knowledge base on opencaptable.dev and are not legal or tax advice. Every result carries a caveats array: pass it on to the user. No company data is read or sent.";

export const KNOWLEDGE_TOOLS: ToolDef[] = [
  {
    name: "search_knowledge",
    title: "Search the equity knowledge base",
    scope: "read",
    external: true,
    description: `Search curated equity resources (guides, templates, official texts, articles) about stock options, BSPCE, vesting, taxes and cap tables. Filter by geo, audience and format. Each item has title, publisher, url, year, topics, and status (verified or unverified). ${NOT_ADVICE}`,
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "What to look for, e.g. \"83(b) election\" or \"BSPCE tax\"" },
        geo: { type: "string", enum: [...GEOS] },
        audience: { type: "string", enum: [...AUDIENCES], description: "employee, founder, or both" },
        format: { type: "string", description: "e.g. guide, template, official, article, video" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Default 10" },
      },
      required: ["q"],
      additionalProperties: false,
    },
    handler: async (args) =>
      fetchKb("resources", {
        q: text(args, "q", { required: true }),
        geo: oneOf(args, "geo", GEOS),
        audience: oneOf(args, "audience", AUDIENCES),
        format: text(args, "format", { max: 50 }),
        limit: limitArg(args),
      }),
  },
  {
    name: "get_rules",
    title: "Get equity rules for a country",
    scope: "read",
    external: true,
    description: `Equity rules for the US or France (tax treatment, thresholds, holding periods, filing deadlines), each with value, the date it applies from, and its official source. Filter by topic. ${NOT_ADVICE}`,
    inputSchema: {
      type: "object",
      properties: {
        geo: { type: "string", enum: [...RULE_GEOS] },
        topic: { type: "string", description: "e.g. tax, 409A, BSPCE, vesting, exercise" },
      },
      required: ["geo"],
      additionalProperties: false,
    },
    handler: async (args) =>
      fetchKb("rules", {
        geo: oneOf(args, "geo", RULE_GEOS, true),
        topic: text(args, "topic", { max: 100 }),
      }),
  },
  {
    name: "get_benchmarks",
    title: "Get equity benchmarks",
    scope: "read",
    external: true,
    description: `Market benchmarks (ESOP pool size, grant sizes by role, vesting norms, exercise windows) with figure, source and date. metric matches part of the metric name. ${NOT_ADVICE}`,
    inputSchema: {
      type: "object",
      properties: {
        metric: { type: "string", description: "Part of the metric name, e.g. \"pool\" or \"engineer\"" },
        geo: { type: "string", description: "e.g. US, France, Europe" },
      },
      additionalProperties: false,
    },
    handler: async (args) =>
      fetchKb("benchmarks", {
        q: text(args, "metric", { max: 100 }),
        geo: text(args, "geo", { max: 50 }),
      }),
  },
];
