import { describe, expect, it } from "vitest";
import { searchHelp } from "./help-search";
import { allArticles, searchDocs, topics } from "./help.server";

describe("help articles (content/help)", () => {
  it("loads every topic with at least one article", () => {
    expect(topics().length).toBeGreaterThan(0);
    for (const t of topics()) expect(t.articles.length, t.slug).toBeGreaterThan(0);
  });

  it("has unique routes, titles and no unfilled placeholders", () => {
    const routes = allArticles().map((a) => a.route);
    expect(new Set(routes).size).toBe(routes.length);
    for (const a of allArticles()) {
      expect(a.title, a.route).not.toBe("");
      expect(a.body + a.title + a.description, a.route).not.toMatch(/\{\{\s*\w+\s*\}\}/);
    }
  });

  it("gives every heading a unique id within its article", () => {
    for (const a of allArticles()) {
      const ids = a.headings.map((h) => h.id);
      expect(new Set(ids).size, a.route).toBe(ids.length);
    }
  });

  it("keeps the routes other pages link to", () => {
    const routes = new Set(allArticles().map((a) => a.route));
    for (const r of ["/help/the-basics/bspce-explained", "/help/the-basics/bsa-explained", "/help/the-basics/vesting-explained", "/help/the-basics/strike-price", "/help/glossary/glossary-terms"])
      expect(routes.has(r), r).toBe(true);
  });
});

describe("searchHelp", () => {
  const docs = searchDocs();
  it("finds an article by its title first", () => {
    expect(searchHelp(docs, "vesting")[0].doc.title.toLowerCase()).toContain("vesting");
  });
  it("needs every word, ignores case and accents", () => {
    expect(searchHelp(docs, "STRIKE price").length).toBeGreaterThan(0);
    expect(searchHelp(docs, "strike zzzqqq")).toEqual([]);
    expect(searchHelp(docs, "évaluation").length).toBe(searchHelp(docs, "evaluation").length);
  });
  it("returns nothing for an empty query", () => {
    expect(searchHelp(docs, "   ")).toEqual([]);
  });
});
