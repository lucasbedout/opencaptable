import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

import { LLM_MODELS, parseJsonAnswer } from "./llm.server";

describe("LLM extraction", () => {
  it("keeps the model ids in one place", () => {
    expect(LLM_MODELS.gatewayDefault).toBe("moonshotai/kimi-k2");
    expect(LLM_MODELS.gatewayFallback).toBe("mistral/mistral-small");
  });

  it("reads a JSON answer wrapped in prose or a code fence, and validates it", () => {
    const answer =
      'Here you go:\n```json\n{"grants":[{"holder_name":"Hana Moreau","holder_email":null,"equity_type":"BSPCE","shares":350,"grant_date":"2025-06-02","strike_price":1.2,"vesting_start_date":null,"cliff_months":12,"vesting_months":48,"grant_reference":"BSPCE 2025-2","subscription_price":null}],"notes":null}\n```';
    const r = parseJsonAnswer(answer);
    expect(r.grants[0]).toMatchObject({ holder_name: "Hana Moreau", shares: 350, equity_type: "BSPCE" });
  });

  it("refuses an answer that does not match the schema", () => {
    expect(() => parseJsonAnswer('{"grants":[{"holder_name":"X","shares":-1}]}')).toThrow();
    expect(() => parseJsonAnswer("no json here")).toThrow();
  });
});
