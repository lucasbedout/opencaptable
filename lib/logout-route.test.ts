import { describe, expect, it, vi } from "vitest";

// /logout redirects to /login and clears the session cookies even when Supabase Auth never answers
// (QA run 3: employee sign-out spun for more than 45 seconds with no redirect).
const { box } = vi.hoisted(() => ({ box: { signOut: (): Promise<unknown> => new Promise(() => {}) } }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { signOut: () => box.signOut() } }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [{ name: "sb-ref-auth-token.0", value: "x" }, { name: "theme", value: "dark" }] }),
}));
vi.mock("@/lib/tenant", () => ({ ACTIVE_COMPANY_COOKIE: "oct_company" }));

import { GET } from "@/app/logout/route";

describe("/logout", () => {
  it("redirects within the revoke timeout when Supabase hangs, and clears the auth cookies", async () => {
    vi.useFakeTimers();
    const pending = GET(new Request("https://app.example/logout"));
    await vi.advanceTimersByTimeAsync(3000);
    const res = await pending;
    vi.useRealTimers();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://app.example/login");
    const set = res.headers.getSetCookie().join("\n");
    expect(set).toMatch(/sb-ref-auth-token\.0=;/);
    expect(set).toMatch(/oct_company=;/);
    expect(set).not.toMatch(/theme=/);
  });

  it("redirects when the revoke call fails", async () => {
    box.signOut = () => Promise.reject(new Error("network"));
    const res = await GET(new Request("https://app.example/logout"));
    expect(res.status).toBe(303);
  });
});
