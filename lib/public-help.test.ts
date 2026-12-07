import { afterEach, describe, expect, it } from "vitest";
import { helpBaseUrl, helpLink, helpRedirectTarget } from "./public-help";

afterEach(() => {
  delete process.env.HOSTED_MODE;
  delete process.env.PUBLIC_HELP_URL;
});

describe("help redirect", () => {
  it("does nothing in self-host mode", () => {
    expect(helpRedirectTarget("/help")).toBeNull();
    expect(helpRedirectTarget("/help/the-basics/vesting-explained")).toBeNull();
    expect(helpBaseUrl()).toBe("/help");
  });

  it("sends /help and its subpaths to the public site in hosted mode", () => {
    process.env.HOSTED_MODE = "true";
    expect(helpRedirectTarget("/help")).toBe("https://opencaptable.dev/help");
    expect(helpRedirectTarget("/help/")).toBe("https://opencaptable.dev/help");
    expect(helpRedirectTarget("/help/the-basics/vesting-explained", "?x=1")).toBe(
      "https://opencaptable.dev/help/the-basics/vesting-explained?x=1"
    );
    expect(helpBaseUrl()).toBe("https://opencaptable.dev/help");
  });

  it("leaves other paths alone", () => {
    process.env.HOSTED_MODE = "true";
    expect(helpRedirectTarget("/helpers")).toBeNull();
    expect(helpRedirectTarget("/dashboard")).toBeNull();
    expect(helpRedirectTarget("/api/help")).toBeNull();
  });

  it("uses PUBLIC_HELP_URL when set", () => {
    process.env.HOSTED_MODE = "1";
    process.env.PUBLIC_HELP_URL = "https://docs.example.test/help/";
    expect(helpRedirectTarget("/help/glossary")).toBe("https://docs.example.test/help/glossary");
  });
});

describe("helpLink", () => {
  it("joins a base and an article path", () => {
    expect(helpLink("/help", "the-basics/strike-price")).toBe("/help/the-basics/strike-price");
    expect(helpLink("https://opencaptable.dev/help", "/the-basics/strike-price")).toBe(
      "https://opencaptable.dev/help/the-basics/strike-price"
    );
    expect(helpLink("/help")).toBe("/help");
  });
});
