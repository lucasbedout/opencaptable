import { describe, expect, it } from "vitest";
import { csrfAllowed } from "./csrf";

const APP = ["https://app.opencaptable.dev"];

describe("csrfAllowed", () => {
  it("allows the app's own origin", () => expect(csrfAllowed("https://app.opencaptable.dev", "same-origin", APP)).toBe(true));
  it("refuses another site, whatever Sec-Fetch-Site says", () => {
    expect(csrfAllowed("https://evil.example", "cross-site", APP)).toBe(false);
    expect(csrfAllowed("https://app.opencaptable.dev.evil.com", "same-origin", APP)).toBe(false);
  });
  it("allows Origin: null when the browser says same-origin (the sign-in Continue button)", () =>
    expect(csrfAllowed("null", "same-origin", APP)).toBe(true));
  it("refuses Origin: null from another site or a sandboxed frame", () => {
    expect(csrfAllowed("null", "cross-site", APP)).toBe(false);
    expect(csrfAllowed("null", "same-site", APP)).toBe(false);
    expect(csrfAllowed("null", null, APP)).toBe(false);
  });
  it("keeps allowing requests with no Origin and no fetch metadata (non-browser clients)", () =>
    expect(csrfAllowed(null, null, APP)).toBe(true));
  it("refuses a missing Origin when the browser says cross-site", () => expect(csrfAllowed(null, "cross-site", APP)).toBe(false));
});
