import { describe, expect, it } from "vitest";
import { isCronRequest } from "./expiry.server";

const req = (auth?: string) => new Request("http://localhost/api/cron/register-import-purge", { headers: auth ? { authorization: auth } : {} });
const SECRET = "fictional-cron-secret-0123456789";

describe("isCronRequest", () => {
  it("accepts the exact bearer secret only", () => {
    expect(isCronRequest(req(`Bearer ${SECRET}`), SECRET)).toBe(true);
    expect(isCronRequest(req(`Bearer ${SECRET}x`), SECRET)).toBe(false);
    expect(isCronRequest(req(SECRET), SECRET)).toBe(false);
    expect(isCronRequest(req(), SECRET)).toBe(false);
  });
  it("refuses everything when the secret is missing or too short", () => {
    expect(isCronRequest(req("Bearer "), "")).toBe(false);
    expect(isCronRequest(req("Bearer short"), "short")).toBe(false);
  });
});
