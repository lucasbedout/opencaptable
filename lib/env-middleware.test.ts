import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ENV_VARS, REQUIRED_ENV, missingRequiredEnv, notConfiguredHtml, notConfiguredMessage } from "./env";
import { updateSession } from "./supabase/middleware";
import { GET as health } from "@/app/api/health/route";

const SET = {
  NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key-value",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-value",
};

describe("missingRequiredEnv (R2-11)", () => {
  it("names the blank required variables, never values", () => {
    expect(REQUIRED_ENV).toEqual(["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]);
    expect(missingRequiredEnv(SET)).toEqual([]);
    expect(missingRequiredEnv({ ...SET, NEXT_PUBLIC_SUPABASE_URL: " \\n" })).toEqual(["NEXT_PUBLIC_SUPABASE_URL"]);
    expect(missingRequiredEnv({})).toEqual(REQUIRED_ENV);
    expect(notConfiguredMessage(["NEXT_PUBLIC_SUPABASE_URL"])).toBe("Server not configured: missing NEXT_PUBLIC_SUPABASE_URL");
    expect(notConfiguredHtml(["A<b>"])).toContain("A&lt;b&gt;");
  });

  it("hosted mode requires DATA_ENCRYPTION_KEY (docs/encryption.md); self-host does not", () => {
    expect(missingRequiredEnv({ ...SET, HOSTED_MODE: "true" })).toEqual(["DATA_ENCRYPTION_KEY"]);
    expect(missingRequiredEnv({ ...SET, HOSTED_MODE: "true", DATA_ENCRYPTION_KEY: "\\n" })).toEqual(["DATA_ENCRYPTION_KEY"]);
    expect(missingRequiredEnv({ ...SET, HOSTED_MODE: "true", DATA_ENCRYPTION_KEY: "k".repeat(44) })).toEqual([]);
    expect(missingRequiredEnv({ ...SET })).toEqual([]);
  });

  it("every variable the code reads is listed once", () => {
    const names = ENV_VARS.map((v) => v.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("middleware and /api/health without Supabase env", () => {
  beforeEach(() => {
    for (const k of REQUIRED_ENV) vi.stubEnv(k, "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("pages get a 503 page, API routes a 503 JSON naming the variables", async () => {
    const page = await updateSession(new NextRequest("http://localhost:3000/dashboard"));
    expect(page.status).toBe(503);
    expect(page.headers.get("content-type")).toContain("text/html");
    const html = await page.text();
    expect(html).toContain("Server not configured");
    expect(html).toContain("NEXT_PUBLIC_SUPABASE_URL");

    const api = await updateSession(new NextRequest("http://localhost:3000/api/mcp", { method: "POST" }));
    expect(api.status).toBe(503);
    expect(await api.json()).toMatchObject({ error: "Server not configured: missing NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY", missing: REQUIRED_ENV });
  });

  it("/api/health answers 503 with names only", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "secret-value");
    const r = await health();
    expect(r.status).toBe(503);
    const body = await r.json();
    expect(body.missing).toEqual(["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"]);
    expect(JSON.stringify(body)).not.toContain("secret-value");
  });
});

describe("/api/auth/confirm refused by CSRF (R2-13)", () => {
  beforeEach(() => {
    for (const [k, v] of Object.entries(SET)) vi.stubEnv(k, v);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("redirects to /login with the reason for any client, never JSON", async () => {
    for (const headers of [{ origin: "null" }, { origin: "https://evil.example" }, { origin: "null", "sec-fetch-site": "cross-site" }] as Record<string, string>[]) {
      const r = await updateSession(new NextRequest("https://app.example.com/api/auth/confirm", { method: "POST", headers }));
      expect(r.status).toBe(303);
      const loc = new URL(r.headers.get("location")!);
      expect(loc.pathname).toBe("/login");
      expect(loc.searchParams.get("error")).toMatch(/blocked for your safety/);
    }
  });

  it("other API routes keep the JSON 403", async () => {
    const r = await updateSession(new NextRequest("https://app.example.com/api/admin/members", { method: "POST", headers: { origin: "https://evil.example" } }));
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: "CSRF validation failed" });
  });
});

describe("docs follow lib/env.ts", () => {
  it("README lists every variable with its scope, .env.local.example has each one", async () => {
    const { readFileSync } = await import("node:fs");
    const readme = readFileSync("README.md", "utf8");
    const example = readFileSync(".env.local.example", "utf8");
    const label = { required: "**Required**", production: "Required in production", "self-host": "Self-host", hosted: "Hosted", optional: "Optional" };
    for (const v of ENV_VARS) {
      expect(readme, v.name).toContain(`| \`${v.name}\` | ${label[v.scope]} |`);
      expect(example, v.name).toMatch(new RegExp(`^${v.name}=`, "m"));
    }
  });
});
