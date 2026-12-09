import { describe, expect, it } from "vitest";
import { cleanDetail, CLIENT_EVENT_STEPS, isClientStep, ONBOARDING_EVENT_STEPS, stepOk, userAgentFamily } from "./onboarding-events";
import { readFileSync } from "node:fs";

describe("onboarding funnel events", () => {
  it("browsers may only report the steps the server cannot see", () => {
    expect(CLIENT_EVENT_STEPS).toEqual(["mfa_enroll_started", "mfa_enroll_error", "mfa_verified"]);
    for (const s of ["company_created", "first_apply", "drafts_created", "signed_in", "nope", 1, null]) expect(isClientStep(s)).toBe(false);
    expect(isClientStep("mfa_enroll_error")).toBe(true);
  });
  it("the migration's step list matches the code", () => {
    const sql = readFileSync("supabase/migrations/20261208120000_onboarding_events.sql", "utf8");
    for (const s of ONBOARDING_EVENT_STEPS) expect(sql).toContain(`'${s}'`);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).not.toMatch(/CREATE POLICY/i);
  });
  it("error steps are failures", () => {
    expect(stepOk("upload_error")).toBe(false);
    expect(stepOk("mfa_enroll_error")).toBe(false);
    expect(stepOk("mfa_verified")).toBe(true);
  });
  it("details are scrubbed and cut at 300 characters", () => {
    expect(cleanDetail("failed for jane@acme.test with eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc")).toBe("failed for [email] with [jwt]");
    expect(cleanDetail("x".repeat(500))!.length).toBe(300);
    expect(cleanDetail("  ")).toBeNull();
    expect(cleanDetail(42)).toBeNull();
  });
  it("keeps the browser and OS family only", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
    const chromeMac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    const chromeIos = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1";
    const edgeWin = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
    const ffAndroid = "Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0";
    expect(userAgentFamily(iphone)).toBe("Safari iOS 18");
    expect(userAgentFamily(chromeMac)).toBe("Chrome macOS");
    expect(userAgentFamily(chromeIos)).toBe("Chrome iOS 17");
    expect(userAgentFamily(edgeWin)).toBe("Edge Windows");
    expect(userAgentFamily(ffAndroid)).toBe("Firefox Android 14");
    expect(userAgentFamily(null)).toBeNull();
  });
});
