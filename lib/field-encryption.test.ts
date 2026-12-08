import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import {
  decryptBytes,
  decryptText,
  deriveCompanyKeyForTest,
  encryptBytes,
  encryptText,
  encryptionEnabled,
  isEncryptedBytes,
  signDownloadToken,
  verifyDownloadToken,
} from "./field-crypto.server";
import {
  aadFor,
  attachCodec,
  decodeAuditRow,
  decodeRow,
  encodeInsertRows,
  encodeLegacyAuditRow,
  renderWebhookPayload,
} from "./field-codec.server";
import { legacyPayloadChange, legacyRowChanges } from "./encrypt-existing.server";

// Field encryption (docs/encryption.md): codec round trips, AAD binding, per-company keys, plaintext
// passthrough during the transition, HKDF vectors, file bytes, and the query-builder hook on a real
// PostgREST builder (fetch faked).

const KEY = Buffer.alloc(32, 7).toString("base64");
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const ROW = "aaaaaaaa-0000-4000-8000-000000000001";
const ROW2 = "aaaaaaaa-0000-4000-8000-000000000002";

const saved = { key: process.env.DATA_ENCRYPTION_KEY, hosted: process.env.HOSTED_MODE };
beforeEach(() => {
  process.env.DATA_ENCRYPTION_KEY = KEY;
  delete process.env.HOSTED_MODE;
});
afterEach(() => {
  if (saved.key === undefined) delete process.env.DATA_ENCRYPTION_KEY;
  else process.env.DATA_ENCRYPTION_KEY = saved.key;
  if (saved.hosted === undefined) delete process.env.HOSTED_MODE;
  else process.env.HOSTED_MODE = saved.hosted;
});

/** RFC 5869 HKDF written out with HMAC, independent of node's hkdfSync. */
function hkdf(ikm: Buffer, salt: Buffer, info: Buffer, len: number): Buffer {
  const prk = createHmac("sha256", salt.length ? salt : Buffer.alloc(32)).update(ikm).digest();
  let t = Buffer.alloc(0);
  const out: Buffer[] = [];
  for (let i = 1; Buffer.concat(out).length < len; i++) {
    t = createHmac("sha256", prk).update(Buffer.concat([t, info, Buffer.from([i])])).digest();
    out.push(t);
  }
  return Buffer.concat(out).subarray(0, len);
}

describe("HKDF per-company keys", () => {
  it("the reference HKDF matches RFC 5869 test case 1", () => {
    const okm = hkdf(
      Buffer.from("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b", "hex"),
      Buffer.from("000102030405060708090a0b0c", "hex"),
      Buffer.from("f0f1f2f3f4f5f6f7f8f9", "hex"),
      42
    );
    expect(okm.toString("hex")).toBe("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");
  });

  it("company keys are HKDF-SHA256(master, salt = company id, info = opencaptable-data-v1)", () => {
    const ref = hkdf(Buffer.from(KEY, "base64"), Buffer.from(A), Buffer.from("opencaptable-data-v1"), 32).toString("hex");
    expect(deriveCompanyKeyForTest(KEY, A)).toBe(ref);
    // Known-answer vector (regression: changing the derivation would make stored data unreadable).
    expect(deriveCompanyKeyForTest(KEY, A)).toBe("342f5b05c2f1b8c7c58dfccf8def66b9f8fc134ab2c81a5a395434dac4bd3f2a");
    expect(deriveCompanyKeyForTest(KEY, B)).not.toBe(deriveCompanyKeyForTest(KEY, A));
  });
});

describe("text values", () => {
  it("round trips, with a random IV and the enc:v1 format", () => {
    const aad = aadFor("allocations", "shares", ROW);
    const c1 = encryptText(A, "12000", aad);
    const c2 = encryptText(A, "12000", aad);
    expect(c1).toMatch(/^enc:v1:[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
    expect(c1).not.toBe(c2);
    expect(c1).not.toContain("12000");
    expect(decryptText(A, c1, aad)).toBe("12000");
  });

  it("AAD binding: a ciphertext moved to another row or column does not decrypt", () => {
    const c = encryptText(A, "12000", aadFor("allocations", "shares", ROW));
    expect(() => decryptText(A, c, aadFor("allocations", "shares", ROW2))).toThrow(/authenticate/);
    expect(() => decryptText(A, c, aadFor("allocations", "exercised_shares", ROW))).toThrow(/authenticate/);
    expect(() => decryptText(A, c, aadFor("company_facts", "shares", ROW))).toThrow(/authenticate/);
  });

  it("another company's key does not decrypt", () => {
    const aad = aadFor("allocations", "shares", ROW);
    const c = encryptText(A, "12000", aad);
    expect(() => decryptText(B, c, aad)).toThrow(/authenticate/);
  });

  it("a tampered ciphertext does not decrypt", () => {
    const aad = aadFor("documents", "title", ROW);
    const c = encryptText(A, "Grant letter", aad);
    const parts = c.slice(7).split(".");
    const ct = Buffer.from(parts[2], "base64");
    ct[0] ^= 1;
    expect(() => decryptText(A, `enc:v1:${parts[0]}.${parts[1]}.${ct.toString("base64")}`, aad)).toThrow();
  });

  it("plaintext written before encryption passes through", () => {
    expect(decryptText(A, "1200", aadFor("allocations", "shares", ROW))).toBe("1200");
  });

  it("self-host without a key stores plaintext; hosted mode refuses", () => {
    delete process.env.DATA_ENCRYPTION_KEY;
    expect(encryptionEnabled()).toBe(false);
    expect(encryptText(A, "5", "x")).toBe("5");
    expect(encodeInsertRows("allocations", A, { id: ROW, shares: 5, args: 1 })).toMatchObject({ shares: 5 });
    process.env.HOSTED_MODE = "true";
    expect(() => encryptText(A, "5", "x")).toThrow(/DATA_ENCRYPTION_KEY/);
    expect(() => encodeInsertRows("allocations", A, { id: ROW, shares: 5 })).toThrow(/DATA_ENCRYPTION_KEY/);
  });

  it("a malformed key is refused", () => {
    process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(16).toString("base64");
    expect(() => encryptText(A, "5", "x")).toThrow(/32 bytes/);
  });
});

describe("file bytes", () => {
  it("round trips byte for byte, bound to the object path", () => {
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 31) % 256);
    const sealed = encryptBytes(A, bytes, "storage.equity-documents.a/b.pdf");
    expect(isEncryptedBytes(sealed)).toBe(true);
    expect(Buffer.from(sealed).includes(Buffer.from(bytes.subarray(0, 64)))).toBe(false);
    expect(Buffer.from(decryptBytes(A, sealed, "storage.equity-documents.a/b.pdf")).equals(Buffer.from(bytes))).toBe(true);
    expect(() => decryptBytes(A, sealed, "storage.equity-documents.a/c.pdf")).toThrow();
    expect(() => decryptBytes(B, sealed, "storage.equity-documents.a/b.pdf")).toThrow();
  });

  it("an object uploaded before encryption is returned as is", () => {
    const pdf = new TextEncoder().encode("%PDF-1.4 hello");
    expect(decryptBytes(A, pdf, "x")).toBe(pdf);
  });
});

describe("rows", () => {
  it("insert gets an id, value defaults, and ciphertexts; select decrypts to the same types", () => {
    const enc = encodeInsertRows("allocations", A, { shares: 1200, strike_price: 0.5, equity_type: "BSPCE", change_reason: "Grant of 1200" }) as Record<string, unknown>;
    expect(typeof enc.id).toBe("string");
    for (const c of ["shares", "strike_price", "exercised_shares", "lapsed_shares", "pending_exercise_shares", "change_reason"])
      expect(String(enc[c])).toMatch(/^enc:v1:/);
    expect(enc.equity_type).toBe("BSPCE");
    expect(JSON.stringify(enc)).not.toMatch(/1200|0\.5/);
    const dec = decodeRow("allocations", A, enc) as Record<string, unknown>;
    expect(dec).toMatchObject({ shares: 1200, strike_price: 0.5, exercised_shares: 0, lapsed_shares: 0, change_reason: "Grant of 1200" });
  });

  it("json columns keep their structure", () => {
    const enc = encodeInsertRows("company_facts", A, { key: "funding_rounds", value: [{ name: "Seed", sharePrice: 2.5 }] }) as Record<string, unknown>;
    expect(String(enc.value)).toMatch(/^enc:v1:/);
    expect((decodeRow("company_facts", A, enc) as Record<string, unknown>).value).toEqual([{ name: "Seed", sharePrice: 2.5 }]);
  });

  it("legacy rows (numeric columns now text) come back as numbers", () => {
    expect(decodeRow("allocations", A, { id: ROW, shares: "1200", strike_price: "0.25", subscription_price: null })).toEqual({
      id: ROW,
      shares: 1200,
      strike_price: 0.25,
      subscription_price: null,
    });
  });

  it("the audit log decrypts row copies with the audited row's AAD", () => {
    const row = encodeInsertRows("allocations", A, { id: ROW, shares: 1200, change_reason: "why", source_document: "a.pdf" }) as Record<string, unknown>;
    const audit = { id: 1, entity: "allocations", entity_id: ROW, before: null, after: row, reason: row.change_reason, source_document: row.source_document };
    const dec = decodeAuditRow(A, audit);
    expect(dec.after).toMatchObject({ shares: 1200 });
    expect(dec.reason).toBe("why");
    expect(dec.source_document).toBe("a.pdf");
  });

  it("legacy audit rows are encrypted by the backfill and read back identical", () => {
    const legacy = { id: 9, entity: "allocations", entity_id: ROW, before: { id: ROW, shares: 1000 }, after: { id: ROW, shares: "1200" }, reason: "raise", source_document: null };
    const change = encodeLegacyAuditRow(A, legacy)!;
    expect(JSON.stringify(change)).not.toMatch(/1000|1200|raise/);
    const merged = decodeAuditRow(A, { ...legacy, ...change });
    expect(merged.before).toEqual({ id: ROW, shares: 1000 });
    expect(merged.after).toEqual({ id: ROW, shares: 1200 });
    expect(merged.reason).toBe("raise");
    expect(encodeLegacyAuditRow(A, { ...legacy, ...change })).toBeNull();
  });

  it("backfill changes: only plaintext columns, nothing when done", () => {
    const ch = legacyRowChanges("allocations", A, { id: ROW, shares: "1200", strike_price: "0.5", note: "x", change_reason: null });
    expect(Object.keys(ch).sort()).toEqual(["shares", "strike_price"]);
    const after = decodeRow("allocations", A, { id: ROW, ...ch });
    expect(after).toEqual({ id: ROW, shares: 1200, strike_price: 0.5 });
    expect(legacyRowChanges("allocations", A, { id: ROW, ...ch })).toEqual({});
  });
});

describe("webhook payloads", () => {
  it("the summary is rendered from the copied ciphertexts at send time", () => {
    const grant = encodeInsertRows("allocations", A, { id: ROW, shares: 1500 }) as Record<string, unknown>;
    const stored = { id: "evt_x", type: "grant.created", company_id: A, data: { grant_id: ROW, equity_type: "BSPCE", shares: grant.shares } };
    expect(JSON.stringify(stored)).not.toContain("1500");
    const out = renderWebhookPayload(A, stored) as { data: Record<string, unknown> };
    expect(out.data.shares).toBe(1500);
    expect(out.data.summary).toBe("Grant of 1500 BSPCE created");

    const doc = encodeInsertRows("documents", A, { id: ROW2, title: "Seed SPA 2.5M" }) as Record<string, unknown>;
    const d = renderWebhookPayload(A, { type: "document.uploaded", data: { document_id: ROW2, title: doc.title } }) as { data: Record<string, unknown> };
    expect(d.data).toMatchObject({ title: "Seed SPA 2.5M", summary: 'Document "Seed SPA 2.5M" uploaded' });
  });

  it("a legacy plaintext payload is encrypted whole and rendered identically", () => {
    const legacy = { id: "evt_y", type: "grant.created", data: { summary: "Grant of 900 BSA created", grant_id: ROW, shares: 900 } };
    const sealed = legacyPayloadChange(A, ROW2, legacy)!;
    expect(sealed).toMatch(/^enc:v1:/);
    expect(renderWebhookPayload(A, sealed, ROW2)).toEqual(legacy);
    expect(legacyPayloadChange(A, ROW2, { type: "member.added", data: { summary: "Member added as holder" } })).toBeNull();
  });
});

describe("download tokens", () => {
  it("bind company, document and expiry", () => {
    const now = 1_800_000_000;
    const t = signDownloadToken(A, ROW, now + 120);
    expect(verifyDownloadToken(A, ROW, t, now)).toBe(true);
    expect(verifyDownloadToken(B, ROW, t, now)).toBe(false);
    expect(verifyDownloadToken(A, ROW2, t, now)).toBe(false);
    expect(verifyDownloadToken(A, ROW, t, now + 121)).toBe(false);
    expect(verifyDownloadToken(A, ROW, t.replace(/.$/, (c) => (c === "A" ? "B" : "A")), now)).toBe(false);
  });
});

describe("query builder hook (real PostgREST builder, fetch faked)", () => {
  function client(respond: (url: URL, init: RequestInit) => unknown) {
    const seen: { url: URL; body: unknown; method: string }[] = [];
    const c = createClient("http://db.test", "anon-key", {
      global: {
        fetch: (async (u: string, init: RequestInit) => {
          const url = new URL(u);
          seen.push({ url, body: init.body ? JSON.parse(String(init.body)) : null, method: String(init.method) });
          return new Response(JSON.stringify(respond(url, init)), { status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch,
      },
    });
    return { c, seen };
  }

  it("encrypts an update body with the id from the filter, and decrypts the returned row", async () => {
    let stored: Record<string, unknown> = {};
    const { c, seen } = client((_u, init) => {
      stored = { id: ROW, ...JSON.parse(String(init.body)) };
      return [stored];
    });
    const q = c.from("allocations").update({ shares: 4000, termination_date: "2026-01-01" });
    attachCodec(q, "allocations", A, "update");
    const { data } = await q.eq("id", ROW).select("shares, termination_date");
    expect(String((seen[0].body as Record<string, unknown>).shares)).toMatch(/^enc:v1:/);
    expect(seen[0].url.searchParams.get("select")).toBe("shares,termination_date,id");
    expect(data).toEqual([{ shares: 4000, termination_date: "2026-01-01" }]);
  });

  it("refuses an update of encrypted columns that is not pinned to one id", async () => {
    const { c } = client(() => []);
    const q = c.from("allocations").update({ change_reason: "x" });
    attachCodec(q, "allocations", A, "update");
    await expect(q.eq("user_id", ROW)).rejects.toThrow(/filter on one id/);
  });

  it("decrypts rows from a select", async () => {
    const enc = encodeInsertRows("documents", A, { id: ROW, title: "Board minutes", file_name: "minutes.pdf" }) as Record<string, unknown>;
    const { c } = client(() => [enc]);
    const q = c.from("documents").select("*");
    attachCodec(q, "documents", A, "select");
    const { data } = await q.eq("id", ROW);
    expect(data).toEqual([expect.objectContaining({ title: "Board minutes", file_name: "minutes.pdf" })]);
  });
});
