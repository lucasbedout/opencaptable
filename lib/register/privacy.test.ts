// Static privacy guarantees of the shareholder register code (ADR-0007):
//   - nothing the register imports, directly or not, reaches an AI SDK or the LLM import module:
//     the register's own code calls no model (an import comes from the company's agent, through
//     /api/mcp, and runs with external AI disabled: no key, no call)
//   - every log line in register code is a fixed label, an action name, an error class name or
//     counts: never a cell, a name, an address or a file name
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const walk = (dir: string): string[] =>
  readdirSync(join(ROOT, dir)).flatMap((n) => {
    const p = join(dir, n);
    return statSync(join(ROOT, p)).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : [];
  });

const ENTRY_POINTS = [
  ...walk("lib/register"),
  ...walk("app/api/admin/register"),
  ...walk("app/api/register"),
  ...walk("app/api/cron/register-import-purge"),
  "components/admin/register-panel.tsx",
  "components/admin/register-cap-table.tsx",
  "components/admin/register-operation-form.tsx",
  "components/admin/register-reports.tsx",
  "components/register-holdings.tsx",
  "components/company-overview.tsx",
  "components/holder-equity.tsx",
  "components/my-equity.tsx",
  ...walk("components/admin/holders"),
  ...walk("app/admin/holders"),
];

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? join(ROOT, spec.slice(2)) : spec.startsWith(".") ? resolve(ROOT, dirname(from), spec) : null;
  if (!base) return null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) if (existsSync(c) && statSync(c).isFile()) return relative(ROOT, c);
  return null;
}

/** Every local module reachable from the entry points, and every package they import. */
function graph() {
  const seen = new Set<string>();
  const packages = new Map<string, string>();
  const queue = [...ENTRY_POINTS];
  while (queue.length) {
    const f = queue.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const src = readFileSync(join(ROOT, f), "utf8");
    for (const m of src.matchAll(/(?:import|export)[^"'`;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^import\s+["']([^"']+)["']/gm)) {
      const spec = m[1] ?? m[2] ?? m[3];
      const local = resolveImport(f, spec);
      if (local) queue.push(local);
      else if (!spec.startsWith(".") && !spec.startsWith("@/")) packages.set(spec, f);
    }
  }
  return { modules: seen, packages };
}

describe("register code and AI", () => {
  const { modules, packages } = graph();
  it("walks the register's modules", () => {
    expect(modules.has("lib/register/import/import.server.ts")).toBe(true);
    expect(modules.has("lib/tenant-db.ts")).toBe(true);
  });
  it("never imports an AI SDK or the LLM import module, directly or through another module", () => {
    const ai = [...packages.keys()].filter((p) => p === "ai" || p.startsWith("@ai-sdk/") || p.startsWith("openai") || p.startsWith("@anthropic-ai/"));
    expect(ai).toEqual([]);
    expect([...modules].filter((m) => /llm|chat|knowledge/.test(m))).toEqual([]);
  });
});

describe("register logs", () => {
  // A log argument may only be: a string literal, an action/step name, an error's class name or
  // code (lib/register/errors.ts: never a value), or a JSON of counts built in the cron route.
  const ALLOWED = [
    /^"[^"]*"$/,
    /^String\(body\.action\)$/,
    /^what$/,
    /^type$/,
    /^e instanceof Error \? e\.name : "error"$/,
    /^e instanceof RegisterError \? e\.code : e instanceof Error \? e\.name : "error"$/,
    /^error\.code \?\? "error"$/,
    /^JSON\.stringify\(r\)$/,
  ];
  const calls: { file: string; args: string[] }[] = [];
  for (const f of ENTRY_POINTS) {
    const src = readFileSync(join(ROOT, f), "utf8");
    for (const m of src.matchAll(/console\.(?:log|info|warn|error|debug)\(([^;]*)\);/g)) calls.push({ file: f, args: m[1].split(/,\s*(?![^()]*\))/).map((a) => a.trim()) });
  }
  it("finds the log calls", () => expect(calls.length).toBeGreaterThan(3));
  it("logs no values from the request, the register or a file", () => {
    const bad = calls.flatMap((c) => c.args.filter((a) => !ALLOWED.some((r) => r.test(a))).map((a) => `${c.file}: ${a}`));
    expect(bad).toEqual([]);
  });
});
