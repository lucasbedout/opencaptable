import { describe, expect, it } from "vitest";
import { llmKeyProblem } from "./llm-key-format";

const tail = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4";

describe("llmKeyProblem (R2-17)", () => {
  it("accepts each provider's key shape", () => {
    expect(llmKeyProblem("anthropic", `sk-ant-api03-${tail}`)).toBeNull();
    expect(llmKeyProblem("openai", `sk-proj-${tail}`)).toBeNull();
    expect(llmKeyProblem("openai", `sk-${tail}`)).toBeNull();
    expect(llmKeyProblem("gateway", `vck_${tail}`)).toBeNull();
    expect(llmKeyProblem("gateway", `  vck_${tail}\n`)).toBeNull();
  });

  it("refuses any other 20-400 character string", () => {
    for (const p of ["anthropic", "openai", "gateway"] as const) {
      expect(llmKeyProblem(p, "x".repeat(40))).toMatch(/^That does not look like a valid key/);
      expect(llmKeyProblem(p, "")).toBe("Paste the API key.");
      expect(llmKeyProblem(p, `sk-ant- ${tail}`)).toMatch(/spaces/);
    }
    expect(llmKeyProblem("openai", "sk-short")).toMatch(/starts with sk-/);
    expect(llmKeyProblem("anthropic", `sk-ant-${"a".repeat(400)}`)).not.toBeNull();
  });

  it("says when the key belongs to another provider", () => {
    expect(llmKeyProblem("openai", `sk-ant-api03-${tail}`)).toMatch(/^This looks like an Anthropic key/);
    expect(llmKeyProblem("anthropic", `vck_${tail}`)).toMatch(/^This looks like a Vercel AI Gateway key/);
    expect(llmKeyProblem("gateway", `sk-proj-${tail}`)).toMatch(/^This looks like an OpenAI key/);
  });
});
