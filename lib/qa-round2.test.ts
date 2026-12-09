import { afterEach, describe, expect, it } from "vitest";
import { defaultCompanyFacts } from "./default-facts";
import { missingFacts, missingFactsNotice, missingFactsWarning } from "./missing-facts";
import { grantName, humanizeIds, unknownItem, uuidsInText } from "./id-labels";
import { collectRefIds, formatValue, humanizeChange, type ChangeRefs, type ValueFormat } from "./change-format";
import { actorLabel, isSystemChange, mergeActivity, systemChangeCount, type AuditEntry } from "./activity";
import { displayLocale, formatCalendarDate, formatDateOnly, formatDateTime, formatTimestamp, formatYearMonth } from "./date-only";
import { formatDateUTC, parseDateOnly } from "./calculations";
import { formatRoundDate } from "./company-facts";
import { mfaStepUpRedirect } from "./auth-redirect";

// QA round 2 (fictitious Acme data only).
const U = "22222222-2222-4222-8222-222222222222";
const G = "11111111-1111-4111-8111-111111111111";
const B = "55555555-5555-4555-8555-555555555555";
const X = "99999999-9999-4999-8999-999999999999";

describe("#40 missing facts are named, never 'neutral defaults'", () => {
  it("lists the facts with no row and says how to record them", () => {
    const facts = { ...defaultCompanyFacts(), provenance: { share_price: { effectiveDate: "2026-01-01", sourceDocument: "x", createdBy: "admin:a" } } };
    expect(missingFacts(facts)).not.toContain("share_price");
    const notice = missingFactsNotice(facts)!;
    expect(notice).toMatch(/^Not recorded yet: fair market value per share, valuation, fully diluted shares,/);
    expect(notice).toMatch(/set_company_fact/);
    expect(notice).not.toMatch(/neutral|default value/i);
    expect(missingFactsWarning(facts)).toMatch(/^Not recorded yet: fmv_per_share, valuation, fully_diluted_shares/);
  });

  it("nothing to say when every fact is recorded", () => {
    const p = { effectiveDate: "2026-01-01", sourceDocument: "x", createdBy: "admin:a" };
    const all = Object.fromEntries(
      ["share_price", "fmv_per_share", "valuation", "fully_diluted_shares", "esop_pool_shares", "default_vesting", "strike_tiers", "funding_rounds", "projection_scenarios"].map((k) => [k, p])
    );
    expect(missingFactsNotice({ provenance: all })).toBeNull();
    expect(missingFactsWarning({ provenance: all })).toBeNull();
  });
});

describe("#30 no bare UUID in History", () => {
  const refs: ChangeRefs = {
    people: { [U]: "Alice Martin" },
    grants: { [G]: grantName({ holder: "Alice Martin", equity_type: "BSPCE", shares: 4800, grant_reference: null }) },
    documents: {},
    facts: {},
    names: { [B]: "import of Dec 7, 2026 (3 drafts)" },
  };
  const fmt: ValueFormat = { money: (n) => `€${n}`, num: (n) => String(n), date: (d) => d };

  it("grant names read holder · type · shares", () => {
    expect(refs.grants[G]).toBe("Alice Martin · BSPCE · 4,800 shares");
  });

  it("replaces ids in free text by names, or 'unknown item #...'", () => {
    expect(humanizeIds(`Link to grant ${G} (batch ${B}), by ${X}`, refs.grants, refs.names!)).toBe(
      `Link to grant Alice Martin · BSPCE · 4,800 shares (batch import of Dec 7, 2026 (3 drafts)), by unknown item #99999999`
    );
    expect(unknownItem(X)).toBe("unknown item #99999999");
    expect(uuidsInText(`a ${G.toUpperCase()} b ${G}`, null)).toEqual([G]);
  });

  it("humanizes summary, reason, notes and warnings of a stored change", () => {
    const c = humanizeChange(
      {
        summary: `Link "Letter" to grant ${G} (1,000 BSPCE, Alice)`,
        reason: `Batch ${B}`,
        decision_note: `Grant ${X} not found`,
        source_document: null,
        preview: { warnings: [`Grant ${G}: strike differs`] },
      },
      refs
    );
    const all = JSON.stringify(c);
    expect(all).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(c.decision_note).toBe("Grant unknown item #99999999 not found");
  });

  it("formatValue never prints a bare id, and the row's own id is not a field", () => {
    expect(formatValue("some_ref", X, refs, fmt)).toBe("unknown item #99999999");
    expect(formatValue("batch_id", B, refs, fmt)).toBe("import of Dec 7, 2026 (3 drafts)");
    expect(formatValue("note", `see ${G}`, refs, fmt)).toBe("see Alice Martin · BSPCE · 4,800 shares");
    expect(formatValue("allocation_id", X, refs, fmt)).toBe("unknown grant #99999999");
  });

  it("collects ids found in summaries, reasons and notes for the API to resolve", () => {
    const ids = collectRefIds([{ tool: "x", summary: `grant ${X}`, reason: `batch ${B}`, preview: { after: { user_id: U } } } as never]);
    expect(ids.other.sort()).toEqual([B, X].sort());
    expect(ids.people).toEqual([U]);
  });
});

describe("system changes in Activity", () => {
  const e = (id: number, actor: string): AuditEntry => ({
    id,
    created_at: `2026-12-0${id}T10:00:00Z`,
    actor,
    action: "UPDATE",
    entity: "documents",
    entity_id: null,
    before: {},
    after: { title: "x" },
    source_document: null,
    reason: null,
    via: null,
    approved_by: null,
    document_id: null,
  });
  const entries = [e(1, "unattributed:postgres"), e(2, "admin:alice@acme.test"), e(3, "unattributed:supabase_admin")];

  it("are hidden by default, shown on request, kept in the data", () => {
    expect(mergeActivity(entries, []).map((i) => i.key)).toEqual(["a:2"]);
    expect(mergeActivity(entries, [], { showSystem: true }).map((i) => i.key)).toEqual(["a:3", "a:2", "a:1"]);
    expect(systemChangeCount(entries)).toBe(2);
    expect(isSystemChange("unattributed:postgres")).toBe(true);
    expect(isSystemChange("admin:alice@acme.test")).toBe(false);
    expect(actorLabel("unattributed:postgres")).toBe("System change (maintenance)");
  });
});

describe("one date locale", () => {
  const TZ = process.env.TZ;
  afterEach(() => {
    process.env.TZ = TZ;
  });

  it("falls back to en-US, never to the browser's locale", () => {
    expect(displayLocale(undefined)).toBe("en-US");
    expect(displayLocale("")).toBe("en-US");
    expect(displayLocale("not a locale!!")).toBe("en-US");
    expect(displayLocale("fr-FR")).toBe("fr-FR");
    expect(formatDateOnly("2026-03-01")).toBe("Mar 1, 2026");
    expect(formatDateOnly("2026-03-01", "fr-FR")).toBe("1 mars 2026");
  });

  it("calendar dates keep the UTC fix in every style and locale", () => {
    for (const tz of ["America/Los_Angeles", "Pacific/Honolulu", "Asia/Tokyo"]) {
      process.env.TZ = tz;
      expect(formatCalendarDate("2024-03-01")).toBe("March 1, 2024");
      expect(formatCalendarDate(parseDateOnly("2024-03-01"), "fr-FR")).toBe("1 mars 2024");
      expect(formatCalendarDate("2024-03-01", "en-US", "monthYear")).toBe("March 2024");
      expect(formatDateUTC(parseDateOnly("2027-02-01"))).toBe("February 1, 2027");
      expect(formatDateUTC(parseDateOnly("2027-02-01"), "long", "fr-FR")).toBe("1 février 2027");
      expect(formatDateUTC(parseDateOnly("2027-02-01"), "monthYear", "fr-FR")).toBe("février 2027");
    }
  });

  it("round dates are only as precise as known, in the app locale", () => {
    expect(formatYearMonth("2025-08-01")).toBe("August 2025");
    expect(formatRoundDate("2025-08", "short", "fr-FR")).toBe("août 2025");
    expect(formatRoundDate("2025")).toBe("2025");
    expect(formatRoundDate(null)).toBe("Date unknown");
  });

  it("timestamps use the same locale (and the viewer's time zone)", () => {
    process.env.TZ = "UTC";
    // ICU versions differ on the space before AM/PM (narrow no-break space or a plain one).
    const sp = (s: string) => s.replace(/[\u202f\u00a0]/g, " ");
    expect(sp(formatDateTime("2026-12-07T18:05:00Z"))).toBe("Dec 7, 2026, 6:05 PM");
    expect(sp(formatDateTime("2026-12-07T18:05:00Z", "fr-FR"))).toBe("7 déc. 2026, 18:05");
    expect(formatTimestamp("2026-12-07T18:05:00Z", "fr-FR")).toBe("7 déc. 2026");
    expect(formatTimestamp(null)).toBe("");
    expect(formatDateTime("garbage")).toBe("garbage");
  });
});

describe("#8 MFA step-up on every page for enrolled owners and admins", () => {
  it("redirects an enrolled owner / admin with an aal1 session, to the page they asked for", () => {
    expect(mfaStepUpRedirect("/dashboard", { mfaRequired: true, enrolled: true })).toBe("/mfa?next=%2Fdashboard");
    expect(mfaStepUpRedirect("/admin", { mfaRequired: true, enrolled: true })).toBe("/mfa?next=%2Fadmin");
  });

  it("leaves alone: not enrolled yet, holders / aal2 (mfaRequired false), and the exit paths", () => {
    expect(mfaStepUpRedirect("/dashboard", { mfaRequired: true, enrolled: false })).toBeNull();
    expect(mfaStepUpRedirect("/dashboard", { mfaRequired: false, enrolled: true })).toBeNull();
    for (const p of ["/mfa", "/mfa?next=/admin", "/logout", "/login"])
      expect(mfaStepUpRedirect(p, { mfaRequired: true, enrolled: true }), p).toBeNull();
  });

  it("no onboarding exception for an owner who HAS a second factor (aal1): they verify it first", () => {
    expect(mfaStepUpRedirect("/onboarding", { mfaRequired: true, enrolled: true })).toBe("/mfa?next=%2Fonboarding");
    expect(mfaStepUpRedirect("/onboarding/import", { mfaRequired: true, enrolled: true })).toBe("/mfa?next=%2Fonboarding%2Fimport");
    expect(mfaStepUpRedirect("/onboarding/import", { mfaRequired: true, enrolled: false })).toBeNull();
  });
});
