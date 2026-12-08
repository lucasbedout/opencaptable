import { describe, expect, it } from "vitest";
import { bearerMatches, dbAccessAlertText } from "./db-access-alert";

describe("db access alert", () => {
  it("accepts only the exact bearer secret", () => {
    expect(bearerMatches("Bearer s3cret", "s3cret")).toBe(true);
    expect(bearerMatches("Bearer wrong", "s3cret")).toBe(false);
    expect(bearerMatches(null, "s3cret")).toBe(false);
    expect(bearerMatches("Bearer s3cret", undefined)).toBe(false);
  });
  it("names role, client and time, and strips control characters", () => {
    const t = dbAccessAlertText({ role: "postgres", application: "mgmt-api\n\rinjected", at: "2026-12-08T10:00:00Z" });
    expect(t.split("\n")[0]).toBe("Direct access to the OpenCaptable production database");
    expect(t).toContain("Role: postgres");
    expect(t).toContain("Client: mgmt-api  injected");
    expect(t).toContain("At: 2026-12-08T10:00:00Z");
  });
  it("survives an empty body", () => {
    expect(dbAccessAlertText(null)).toContain("Role: postgres");
  });
});
