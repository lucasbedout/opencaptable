// One local port everywhere (DOCS): package.json, .env.local.example, Supabase local auth config,
// app-config default, isolation suite default, README / AGENTS / runbook.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function files(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(join(ROOT, dir))) {
    const p = join(dir, f);
    if (statSync(join(ROOT, p)).isDirectory()) files(p, out);
    else if (/\.(ts|tsx|md|toml|mjs|json|example)$/.test(f)) out.push(p);
  }
  return out;
}

describe("local port", () => {
  it("is 3000 in every file that names one", () => {
    expect(JSON.parse(read("package.json")).scripts.dev).toBe("next dev -p 3000");
    expect(read(".env.local.example")).toContain("NEXT_PUBLIC_APP_URL=http://localhost:3000");
    expect(read("supabase/config.toml")).toContain('site_url = "http://localhost:3000"');
    expect(read("tests/isolation/helpers.ts")).toContain('"http://localhost:3000"');
    const all = ["README.md", "AGENTS.md", ".env.local.example", "vitest.isolation.config.ts", ...files("docs"), ...files("supabase"), ...files("tests"), ...files("lib"), ...files("app")];
    for (const f of all) {
      const ports = [...read(f).matchAll(/localhost:(\d{4})/g)].map((m) => m[1]);
      for (const p of ports) expect(`${f}: ${p}`).toBe(`${f}: ${f === "lib/supabase/middleware.ts" && p === "3001" ? "3001" : "3000"}`);
    }
  });
});
