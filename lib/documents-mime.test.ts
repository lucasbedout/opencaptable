import { describe, expect, it } from "vitest";
import { detectMimeType } from "./documents.server";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("detectMimeType: JSON (a register import's kept payload)", () => {
  it("accepts a .json file that parses, from the register import only", () => {
    expect(detectMimeType("register-import.json", bytes('{"source":"demo"}'), { registerPayload: true })).toBe("application/json");
  });
  it("refuses .json as an ordinary document upload", () => {
    expect(() => detectMimeType("register-import.json", bytes('{"source":"demo"}'))).toThrow(/Unsupported file type \.json/);
  });
  it("refuses a .json file that does not parse, and a binary renamed .json", () => {
    expect(() => detectMimeType("x.json", bytes("{not json"), { registerPayload: true })).toThrow(/does not match its \.json extension/);
    expect(() => detectMimeType("x.json", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe]), { registerPayload: true })).toThrow(/\.json/);
  });
  it("does not let the register flag open other types", () => {
    expect(() => detectMimeType("x.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04]), { registerPayload: true })).toThrow(/Unsupported file type/);
  });
  it("still refuses an unknown extension", () => {
    expect(() => detectMimeType("x.exe", bytes("MZ"))).toThrow(/Unsupported file type/);
  });
});
