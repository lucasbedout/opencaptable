import { describe, expect, it } from "vitest";
import { publicFacts } from "@/lib/company-facts.server";
import { defaultCompanyFacts } from "@/lib/default-facts";

describe("publicFacts", () => {
  it("drops round notes and provenance, keeps the figures", () => {
    const base = defaultCompanyFacts();
    const facts = {
      ...base,
      fundingRounds: [{ name: "Seed", date: "2025-08", sharePrice: 10, valuation: 1_000_000, description: "internal email notes" }],
      provenance: { share_price: { effectiveDate: "2025-08-01", sourceDocument: "board-minutes.pdf", createdBy: "agent:x" } },
    };
    const out = publicFacts(facts);
    expect(out.fundingRounds[0].description).toBe("");
    expect(out.fundingRounds[0].sharePrice).toBe(10);
    expect(out.provenance).toEqual({});
    expect(JSON.stringify(out)).not.toContain("internal email notes");
    expect(JSON.stringify(out)).not.toContain("board-minutes.pdf");
  });
});
