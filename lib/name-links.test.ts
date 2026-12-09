import { describe, expect, it } from "vitest";
import { containsLinkOrEmail, NAME_LINK_MESSAGE, nameLinkError } from "./validation";

// Names shown in our emails must not read as links (mail clients linkify domains and addresses).
describe("no links in names", () => {
  it.each([
    "https://evil.example",
    "Visit http://x.io now",
    "acme.com",
    "Acme (acme.com)",
    "Free money at win-big.co.uk",
    "www.acme",
    "WWW.ACME.FR",
    "contact@acme.test",
    "Eve <eve@evil.test>",
    "evil.xyz",
    "evil.photography",
    "paypal.com-secure",
    "mailto:eve",
    "javascript:alert(1)",
    "Acme。com",
    "Acme．com",
    "eve＠evil",
    "evil​.com",
    "xn--80ak6aa92e.com",
    "Bücher.de",
    "Ivan's site.рф",
  ])("rejects %j", (name) => {
    expect(containsLinkOrEmail(name)).toBe(true);
    expect(nameLinkError(name)).toBe(NAME_LINK_MESSAGE);
  });

  it.each([
    "Acme",
    "Acme SAS",
    "Acme S.A.S.",
    "Acme S.A.",
    "J. R. R. Tolkien",
    "Jean-Pierre Dupont",
    "Chloé Durand",
    "Zoé M.",
    "Dr. Who",
    "Acme Inc.",
    "Acme 2.0",
    "Fonds 1.5 Capital",
    "O'Brien & Co",
    "Société Générale",
    "株式会社アクメ",
    "",
  ])("accepts %j", (name) => {
    expect(containsLinkOrEmail(name)).toBe(false);
    expect(nameLinkError(name)).toBeNull();
  });

  it("the message", () => {
    expect(NAME_LINK_MESSAGE).toBe("Names can't contain links or email addresses.");
    expect(nameLinkError(null)).toBeNull();
  });
});
