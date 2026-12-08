import { describe, expect, it, vi } from "vitest";

// The OpenAPI document: every tool appears exactly once, and the document passes a structural
// OpenAPI 3.1 check (required fields, refs that resolve, unique operation ids, valid status codes,
// declared security schemes, path parameters declared). No validator dependency: the rules are below.

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/company-facts.server", () => ({ getCompanyFacts: async () => ({}) }));

import { TOOLS } from "@/lib/agent/tools";
import { TOOL_ERROR_STATUS, buildOpenApi } from "./openapi";
import { GET } from "@/app/api/openapi.json/route";

type Json = Record<string, unknown>;
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

/** Structural OpenAPI 3.1 check. Returns a list of problems (empty = valid). */
function checkOpenApi31(doc: Json): string[] {
  const errors: string[] = [];
  const obj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
  if (typeof doc.openapi !== "string" || !/^3\.1\.\d+$/.test(doc.openapi)) errors.push("openapi must be 3.1.x");
  const info = doc.info;
  if (!obj(info) || typeof info.title !== "string" || typeof info.version !== "string") errors.push("info.title and info.version are required");
  if (obj(info) && obj(info.license) && info.license.identifier && info.license.url) errors.push("license: identifier and url are exclusive");
  if (!obj(doc.paths) && !obj(doc.components) && !obj(doc.webhooks)) errors.push("paths, components or webhooks required");
  for (const s of (doc.servers as Json[] | undefined) ?? []) if (typeof s.url !== "string") errors.push("server without url");

  const components = (obj(doc.components) ? doc.components : {}) as Json;
  const schemes = (obj(components.securitySchemes) ? components.securitySchemes : {}) as Record<string, Json>;
  for (const [name, s] of Object.entries(schemes)) {
    if (!["apiKey", "http", "mutualTLS", "oauth2", "openIdConnect"].includes(String(s.type))) errors.push(`securityScheme ${name}: bad type`);
    if (s.type === "http" && typeof s.scheme !== "string") errors.push(`securityScheme ${name}: scheme required`);
    if (s.type === "apiKey" && (typeof s.name !== "string" || !["query", "header", "cookie"].includes(String(s.in)))) errors.push(`securityScheme ${name}: name/in`);
  }
  const checkSecurity = (sec: unknown, where: string) => {
    if (sec === undefined) return;
    if (!Array.isArray(sec)) return errors.push(`${where}: security must be an array`);
    for (const req of sec) for (const [k, v] of Object.entries(req as Json)) {
      if (!schemes[k]) errors.push(`${where}: unknown security scheme ${k}`);
      if (!Array.isArray(v)) errors.push(`${where}: scopes must be an array`);
    }
  };
  checkSecurity(doc.security, "root");

  // Every $ref resolves inside the document.
  const resolve = (pointer: string) => {
    if (!pointer.startsWith("#/")) return true;
    let cur: unknown = doc;
    for (const part of pointer.slice(2).split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"))) {
      if (!obj(cur) || !(part in cur)) return false;
      cur = cur[part];
    }
    return true;
  };
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}/${i}`));
    if (!obj(v)) return;
    if (typeof v.$ref === "string" && !resolve(v.$ref)) errors.push(`${path}: unresolved $ref ${v.$ref}`);
    for (const [k, x] of Object.entries(v)) walk(x, `${path}/${k}`);
  };
  walk(doc, "#");

  const opIds = new Set<string>();
  for (const [p, item] of Object.entries((doc.paths as Json) ?? {})) {
    if (!p.startsWith("/")) errors.push(`path ${p} must start with /`);
    if (!obj(item)) {
      errors.push(`path ${p}: not an object`);
      continue;
    }
    const templated = [...p.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
    for (const m of METHODS) {
      const op = item[m];
      if (op === undefined) continue;
      if (!obj(op)) {
        errors.push(`${m} ${p}: not an object`);
        continue;
      }
      if (typeof op.operationId === "string") {
        if (opIds.has(op.operationId)) errors.push(`duplicate operationId ${op.operationId}`);
        opIds.add(op.operationId);
      }
      if (!obj(op.responses) || Object.keys(op.responses).length === 0) errors.push(`${m} ${p}: responses required`);
      for (const [code, r] of Object.entries(op.responses as Json)) {
        if (!/^([1-5]\d\d|[1-5]XX|default)$/.test(code)) errors.push(`${m} ${p}: bad status ${code}`);
        if (obj(r) && !r.$ref && typeof r.description !== "string") errors.push(`${m} ${p} ${code}: description required`);
      }
      if (op.requestBody !== undefined && (!obj(op.requestBody) || !obj(op.requestBody.content))) errors.push(`${m} ${p}: requestBody.content required`);
      const params = [...((item.parameters as Json[]) ?? []), ...((op.parameters as Json[]) ?? [])];
      for (const prm of params) {
        if (typeof prm.name !== "string" || !["query", "header", "path", "cookie"].includes(String(prm.in))) errors.push(`${m} ${p}: bad parameter`);
        if (prm.in === "path" && prm.required !== true) errors.push(`${m} ${p}: path parameter must be required`);
        if (!prm.schema && !prm.content) errors.push(`${m} ${p}: parameter ${String(prm.name)} needs schema`);
      }
      for (const t of templated)
        if (!params.some((x) => x.in === "path" && x.name === t)) errors.push(`${m} ${p}: path parameter ${t} not declared`);
      checkSecurity(op.security, `${m} ${p}`);
    }
  }
  return errors;
}

const doc = buildOpenApi(TOOLS, { serverUrl: "https://app.example.test/", kbUrl: "https://opencaptable.dev" }) as Json & {
  paths: Record<string, Record<string, Json>>;
};

describe("OpenAPI document", () => {
  it("is structurally valid OpenAPI 3.1", () => {
    expect(checkOpenApi31(doc)).toEqual([]);
    expect(doc.openapi).toBe("3.1.0");
  });

  it("the checker catches broken documents", () => {
    expect(checkOpenApi31({ openapi: "3.0.3", info: {}, paths: {} }).length).toBeGreaterThan(0);
    const broken = structuredClone(doc) as Json & { paths: Record<string, Record<string, Json>> };
    broken.paths["/api/agent/get_cap_table"].post.responses = { "200": { $ref: "#/components/responses/Nope" } };
    broken.paths["/x/{id}"] = { get: { operationId: "get_cap_table", responses: { ok: { description: "x" } } } };
    const errs = checkOpenApi31(broken);
    expect(errs.join("\n")).toMatch(/unresolved \$ref/);
    expect(errs.join("\n")).toMatch(/duplicate operationId/);
    expect(errs.join("\n")).toMatch(/bad status ok/);
    expect(errs.join("\n")).toMatch(/path parameter id not declared/);
  });

  it("every tool appears exactly once, as POST /api/agent/<tool> with its inputSchema", () => {
    const ops = Object.entries(doc.paths).flatMap(([p, item]) => Object.entries(item).filter(([m]) => METHODS.includes(m)).map(([m, op]) => ({ p, m, op })));
    for (const t of TOOLS) {
      const mine = ops.filter((o) => o.op.operationId === t.name);
      expect(mine, t.name).toHaveLength(1);
      expect(mine[0].p).toBe(`/api/agent/${t.name}`);
      expect(mine[0].m).toBe("post");
      const body = mine[0].op.requestBody as { content: { "application/json": { schema: unknown } }; required: boolean };
      expect(body.content["application/json"].schema).toEqual(t.inputSchema);
      expect(mine[0].op["x-scope"]).toBe(t.scope);
      expect(String(mine[0].op.description)).toContain(`\`${t.scope}\` scope`);
    }
    const toolPaths = Object.keys(doc.paths).filter((p) => p.startsWith("/api/agent/") && p !== "/api/agent/tools");
    expect(toolPaths).toHaveLength(TOOLS.length);
  });

  it("documents bearer auth, the error statuses and Retry-After on 429 and 503", () => {
    const components = doc.components as { securitySchemes: Record<string, Json>; responses: Record<string, Json> };
    expect(components.securitySchemes.agentToken).toMatchObject({ type: "http", scheme: "bearer" });
    const op = doc.paths["/api/agent/get_cap_table"].post as { responses: Json; security: unknown };
    expect(op.security).toEqual([{ agentToken: [] }]);
    for (const status of [...new Set(Object.values(TOOL_ERROR_STATUS))].map(String)) expect(op.responses, status).toHaveProperty(status);
    expect(op.responses).toHaveProperty("401");
    expect(op.responses).toHaveProperty("429");
    expect(components.responses.RateLimited.headers).toHaveProperty("Retry-After");
    expect(components.responses.Unavailable.headers).toHaveProperty("Retry-After");
  });

  it("includes the exports, health, and the knowledge base on its own server", () => {
    expect(doc.paths["/api/admin/export/cap-table.csv"].get).toBeDefined();
    expect(doc.paths["/api/admin/export/holders.csv"].get).toBeDefined();
    expect(doc.paths["/api/health"].get.security).toEqual([]);
    expect(doc.paths["/kb/rules"].servers).toEqual([expect.objectContaining({ url: "https://opencaptable.dev/api/kb" })]);
    expect(doc.servers).toEqual([expect.objectContaining({ url: "https://app.example.test" })]);
  });

  it("GET /api/openapi.json is public, cached and generated from TOOLS", async () => {
    const r = await GET(new Request("https://app.example.test/api/openapi.json"));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toMatch(/public/);
    const body = (await r.json()) as Json & { paths: Json };
    expect(checkOpenApi31(body)).toEqual([]);
    expect(Object.keys(body.paths)).toContain("/api/agent/export_cap_table");
  });
});
