import { describe, expect, it } from "vitest";
import { MAX_FILENAME_LENGTH, fileExtension, sanitizeFilename } from "./filenames";

describe("sanitizeFilename", () => {
  it("drops directory parts (QA: ../../etc/passwd.pdf)", () => {
    expect(sanitizeFilename("../../etc/passwd.pdf")).toBe("passwd.pdf");
    expect(sanitizeFilename("..\\..\\windows\\system32\\evil.pdf")).toBe("evil.pdf");
    expect(sanitizeFilename("/abs/path/grant.pdf")).toBe("grant.pdf");
    expect(sanitizeFilename("a/b/../c.pdf")).toBe("c.pdf");
  });

  it("never returns a dot name, a hidden file or an empty string", () => {
    expect(sanitizeFilename("..")).toBe("document");
    expect(sanitizeFilename("../")).toBe("document");
    expect(sanitizeFilename("")).toBe("document");
    expect(sanitizeFilename(undefined)).toBe("document");
    expect(sanitizeFilename(".htaccess")).toBe("document.htaccess");
    expect(sanitizeFilename("...pdf")).toBe("document.pdf");
    expect(sanitizeFilename(".pdf")).toBe("document.pdf");
    expect(sanitizeFilename("   .pdf")).toBe("document.pdf");
    expect(sanitizeFilename("@@@.pdf")).toBe("document.pdf");
  });

  it("removes control and invisible characters, including ones hiding a separator", () => {
    expect(sanitizeFilename("grant\u0000letter.pdf")).toBe("grantletter.pdf");
    expect(sanitizeFilename("a\nb\r\tc.pdf")).toBe("abc.pdf");
    // Right-to-left override used to disguise an extension.
    expect(sanitizeFilename("invoice‮fdp.exe")).toBe("invoicefdp.exe");
    expect(sanitizeFilename("x​/../y.pdf")).toBe("y.pdf");
  });

  it("keeps letters of any script, digits, dot, dash, underscore and space", () => {
    expect(sanitizeFilename("PV AGE 2025-08-13.pdf")).toBe("PV AGE 2025-08-13.pdf");
    expect(sanitizeFilename("Lettre d'attribution Élodie.pdf")).toBe("Lettre d_attribution Élodie.pdf");
    expect(sanitizeFilename("株式_計画.pdf")).toBe("株式_計画.pdf");
    expect(sanitizeFilename("a<script>b.pdf")).toBe("a_script_b.pdf");
    expect(sanitizeFilename("a   b.pdf")).toBe("a b.pdf");
    expect(sanitizeFilename("a;rm -rf;.pdf")).toBe("a_rm -rf.pdf");
  });

  it("keeps the extension, lowercased, and caps the length", () => {
    expect(sanitizeFilename("Report.PDF")).toBe("Report.pdf");
    const out = sanitizeFilename("x".repeat(500) + ".pdf");
    expect(out.length).toBe(MAX_FILENAME_LENGTH);
    expect(out.endsWith(".pdf")).toBe(true);
    expect(Array.from(sanitizeFilename("é".repeat(400) + ".pdf")).length).toBeLessThanOrEqual(MAX_FILENAME_LENGTH);
  });

  it("is idempotent", () => {
    for (const raw of ["../../etc/passwd.pdf", "a<b>.PDF", "  x  ", "株式.xlsx", "..", "a\u0000b"]) {
      const once = sanitizeFilename(raw);
      expect(sanitizeFilename(once)).toBe(once);
    }
  });
});

describe("fileExtension", () => {
  it("reads a short alphanumeric extension only", () => {
    expect(fileExtension("a.pdf")).toBe("pdf");
    expect(fileExtension("a.tar.gz")).toBe("gz");
    expect(fileExtension("noext")).toBe("");
    expect(fileExtension("a.p/df")).toBe("");
  });
});
