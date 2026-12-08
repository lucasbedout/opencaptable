import { describe, expect, it } from "vitest";
import { DOCUMENT_FOLDERS, FOLDER_HINTS, FOLDER_LABELS } from "./documents";

describe("document folder labels (English UI)", () => {
  it("are English, one per folder", () => {
    expect(FOLDER_LABELS).toEqual({
      bylaws: "Bylaws",
      register: "Share register",
      grant_letters: "Grant letters",
      meetings: "Board & shareholder meetings",
      plans: "Equity plans",
      fundraising: "Fundraising",
      other: "Other",
      import_source: "Import files",
    });
    for (const f of DOCUMENT_FOLDERS) {
      expect(FOLDER_LABELS[f]).toBeTruthy();
      expect(FOLDER_HINTS[f]).toBeTruthy();
    }
    expect(Object.values(FOLDER_LABELS).join(" ")).not.toMatch(/Statuts|Registre|Lettres|Levées|AG & PV/);
  });
});
