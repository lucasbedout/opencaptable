import { describe, expect, it } from "vitest";
import { slugifyTokenName, TOKEN_NAME_RE, tokenNameError } from "./token-name";

describe("agent token names", () => {
  it("slugifies as the admin types", () => {
    expect(slugifyTokenName("Legal Agent")).toBe("legal-agent");
    expect(slugifyTokenName("Grök_Bot!")).toBe("grok-bot-");
    expect(slugifyTokenName("  --My   Bot")).toBe("my-bot");
    expect(slugifyTokenName("legal-")).toBe("legal-");
    expect(slugifyTokenName("a".repeat(60))).toHaveLength(41);
  });

  it("validates with the server rule", () => {
    expect(tokenNameError("legal-agent")).toBeNull();
    expect(tokenNameError("")).toBe("Enter a name.");
    expect(tokenNameError("a")).toBe("Use at least 2 characters.");
    expect(tokenNameError("legal-")).toBe("The name cannot end with a dash.");
    expect(tokenNameError("Legal")).not.toBeNull();
    // Whatever the slugifier produces (minus a trailing dash) passes the server regex.
    for (const raw of ["Legal Agent", "Grök_Bot!", "x9 test", "Claude Code"]) {
      const name = slugifyTokenName(raw).replace(/-+$/, "");
      expect(tokenNameError(name)).toBeNull();
      expect(TOKEN_NAME_RE.test(name)).toBe(true);
    }
  });
});
