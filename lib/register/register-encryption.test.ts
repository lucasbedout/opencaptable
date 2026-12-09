// The register and field encryption: every register value column goes through the codec (AAD
// table.column.id), blind indexes are stable per company and value but differ across companies,
// audit copies decrypt (reason from change_reason or note), and the version-conflict retry.
// Fictional values only.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { aadFor, BLIND_INDEXES, blindKey, decodeAuditRow, decodeRow, encodeInsertRows, encodeUpdateBody, ENCRYPTED_COLUMNS } from "@/lib/field-codec.server";
import { decryptText, isEncryptedText } from "@/lib/field-crypto.server";
import { ConflictRetryExhausted, dbErrorCode, DB_MESSAGES, withVersionRetry } from "./errors";

const KEY = Buffer.alloc(32, 9).toString("base64");
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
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

describe("register columns are encrypted (decision: everything but ids, numbers, kinds, dates, statuses)", () => {
  it("covers quantities, prices, ratios, identity, descriptions, staged rows and evidence", () => {
    expect(Object.keys(ENCRYPTED_COLUMNS.register_lines)).toEqual(["quantity"]);
    expect(Object.keys(ENCRYPTED_COLUMNS.register_operations)).toEqual(
      expect.arrayContaining(["description", "ratio_numerator", "ratio_denominator", "rounding", "unit_price", "nominal_value_after", "source_id", "change_reason", "source_document"])
    );
    expect(Object.keys(ENCRYPTED_COLUMNS.shareholder_accounts)).toEqual(
      expect.arrayContaining(["display_name", "first_name", "last_name", "birth_date", "birth_place", "nationality", "legal_name", "registration_number", "representative", "address", "email", "note"])
    );
    expect(Object.keys(ENCRYPTED_COLUMNS.security_classes)).toEqual(expect.arrayContaining(["code", "name", "nominal_value", "exercise_ratio_numerator", "exercise_price", "characteristics"]));
    expect(Object.keys(ENCRYPTED_COLUMNS.pool_authorizations)).toEqual(expect.arrayContaining(["quantity", "resolution"]));
    expect(Object.keys(ENCRYPTED_COLUMNS.register_import_rows)).toEqual(["source_id", "data", "issues"]);
    expect(Object.keys(ENCRYPTED_COLUMNS.register_import_batches)).toEqual(expect.arrayContaining(["label", "resolutions", "sheets"]));
    expect(Object.keys(ENCRYPTED_COLUMNS.register_evidence)).toEqual(expect.arrayContaining(["signers", "signature_reference", "note"]));
    expect(Object.keys(ENCRYPTED_COLUMNS.register_valuations)).toEqual(expect.arrayContaining(["price_per_unit", "basis"]));
    expect(Object.keys(ENCRYPTED_COLUMNS.security_class_terms)).toEqual(expect.arrayContaining(["ratio_numerator", "ratio_denominator", "exercise_price"]));
  });

  it("a line round-trips: an integer quantity, bound to its row", () => {
    const id = "aaaaaaaa-0000-4000-8000-000000000001";
    const [row] = encodeInsertRows("register_lines", A, [{ id, operation_id: "o", account_id: "x", security_class_id: "c", quantity: -731_957, pool_effect: "grant" }]) as Record<string, unknown>[];
    expect(isEncryptedText(row.quantity)).toBe(true);
    expect(row.pool_effect).toBe("grant");
    expect(JSON.stringify(row)).not.toContain("731957");
    expect(decodeRow("register_lines", A, row)).toMatchObject({ quantity: -731_957 });
    // Moved to another row, column or company: does not decrypt.
    expect(() => decodeRow("register_lines", A, { ...row, id: "aaaaaaaa-0000-4000-8000-000000000002" })).toThrow();
    expect(() => decodeRow("register_lines", B, row)).toThrow();
    expect(() => decryptText(A, row.quantity as string, aadFor("register_operations", "unit_price", id))).toThrow();
  });

  it("an account's identity and an operation's terms are ciphertext; ids, numbers, kinds and dates are not", () => {
    const [acct] = encodeInsertRows("shareholder_accounts", A, [{ kind: "individual", display_name: "Ana Fictive", birth_date: "1990-05-17", address: "1 rue Imaginaire", source_id: "demo:holder:H-001" }]) as Record<string, unknown>[];
    expect(typeof acct.id).toBe("string");
    expect(acct.kind).toBe("individual");
    for (const c of ["display_name", "birth_date", "address", "source_id"]) expect(isEncryptedText(acct[c])).toBe(true);
    expect(acct.source_key).toBe(blindKey(A, "shareholder_accounts", "source_id", "demo:holder:H-001"));
    expect(JSON.stringify(acct)).not.toMatch(/Ana|1990|Imaginaire|H-001/);
    const [op] = encodeInsertRows("register_operations", A, [{ kind: "conversion", effective_date: "2024-05-01", inscription_date: "2024-05-02", ratio_numerator: 30, ratio_denominator: 1, rounding: "down", unit_price: 12.5, description: "BSA AIR conversion (fictional)" }]) as Record<string, unknown>[];
    expect([op.kind, op.effective_date, op.inscription_date]).toEqual(["conversion", "2024-05-01", "2024-05-02"]);
    for (const c of ["ratio_numerator", "ratio_denominator", "rounding", "unit_price", "description"]) expect(isEncryptedText(op[c])).toBe(true);
    expect(decodeRow("register_operations", A, op)).toMatchObject({ ratio_numerator: 30, ratio_denominator: 1, rounding: "down", unit_price: 12.5 });
  });

  it("blind indexes: same value and company, same key; another company or value, another key; computed on update too", () => {
    expect(BLIND_INDEXES.security_classes).toEqual({ code_key: "code", source_key: "source_id" });
    const k1 = blindKey(A, "security_classes", "code", "AO");
    expect(k1).toMatch(/^[0-9a-f]{64}$/);
    expect(blindKey(A, "security_classes", "code", "AO")).toBe(k1);
    expect(blindKey(B, "security_classes", "code", "AO")).not.toBe(k1);
    expect(blindKey(A, "security_classes", "code", "ADP-A")).not.toBe(k1);
    expect(blindKey(A, "share_pools", "name", "AO")).not.toBe(k1);
    const upd = encodeUpdateBody("share_pools", A, "aaaaaaaa-0000-4000-8000-000000000003", { name: "Plan 2025 (fictional)" });
    expect(upd.name_key).toBe(blindKey(A, "share_pools", "name", "Plan 2025 (fictional)"));
    expect(isEncryptedText(upd.name)).toBe(true);
  });

  it("audit copies of register rows decrypt; the reason comes from change_reason or, for an account, its note", () => {
    const id = "aaaaaaaa-0000-4000-8000-000000000004";
    const [acct] = encodeInsertRows("shareholder_accounts", A, [{ id, kind: "individual", display_name: "Ana Fictive", note: "met at the AGM (fictional)" }]) as Record<string, unknown>[];
    const audit = decodeAuditRow(A, { entity: "shareholder_accounts", entity_id: id, before: null, after: acct, reason: acct.note, source_document: null });
    expect(audit.after).toMatchObject({ display_name: "Ana Fictive" });
    expect(audit.reason).toBe("met at the AGM (fictional)");
    const [op] = encodeInsertRows("register_operations", A, [{ id, kind: "issuance", change_reason: "Grant letter (fictional)", source_document: "PV AGE (fictional)" }]) as Record<string, unknown>[];
    const a2 = decodeAuditRow(A, { entity: "register_operations", entity_id: id, before: null, after: op, reason: op.change_reason, source_document: op.source_document });
    expect([a2.reason, a2.source_document]).toEqual(["Grant letter (fictional)", "PV AGE (fictional)"]);
  });

  it("hosted mode without the key refuses to write register values", () => {
    delete process.env.DATA_ENCRYPTION_KEY;
    process.env.HOSTED_MODE = "true";
    expect(() => encodeInsertRows("register_lines", A, [{ quantity: 1 }])).toThrow(/DATA_ENCRYPTION_KEY/);
  });
});

describe("version conflicts (decision 1): re-read, re-validate, retry at most 3 times", () => {
  const noPause = { pause: async () => undefined };
  it("returns the first attempt that is not a conflict", async () => {
    const seen: number[] = [];
    const r = await withVersionRetry(async (n) => {
      seen.push(n);
      return n < 3 ? { conflict: true } : { done: `posted on attempt ${n}` };
    }, noPause);
    expect(r).toBe("posted on attempt 3");
    expect(seen).toEqual([1, 2, 3]);
  });
  it("gives up after 3 conflicts with a retryable error, and never retries a real error", async () => {
    let calls = 0;
    await expect(withVersionRetry(async () => (calls++, { conflict: true }), noPause)).rejects.toBeInstanceOf(ConflictRetryExhausted);
    expect(calls).toBe(3);
    let n = 0;
    await expect(
      withVersionRetry(async () => {
        n++;
        throw new Error("negative balance");
      }, noPause)
    ).rejects.toThrow("negative balance");
    expect(n).toBe(1);
  });
  it("two writers on one version: the second re-reads and writes after the first, with the next number", async () => {
    // A tiny in-memory writer with the database's rule: write only at the current version.
    const db = { version: 0, numbers: [] as number[] };
    const write = (version: number) => {
      if (version !== db.version) return false;
      db.version += 1;
      db.numbers.push(db.numbers.length + 1);
      return true;
    };
    const writer = () => {
      let read = -1;
      return withVersionRetry(async () => {
        read = db.version; // read the ledger
        await Promise.resolve(); // both read before either writes
        return write(read) ? { done: db.numbers[db.numbers.length - 1] } : { conflict: true };
      }, noPause);
    };
    const [a, b] = await Promise.all([writer(), writer()]);
    expect([a, b].sort()).toEqual([1, 2]);
    expect(db.numbers).toEqual([1, 2]);
  });
  it("database errors map to codes with generic messages (never the database's text)", () => {
    expect(dbErrorCode({ code: "OC001" })).toEqual({ code: "version_conflict", status: 409 });
    expect(dbErrorCode({ code: "OC409" })).toEqual({ code: "state_conflict", status: 409 });
    expect(dbErrorCode({ code: "XX000" })).toEqual({ code: "internal", status: 500 });
    for (const m of Object.values(DB_MESSAGES)) expect(m).not.toMatch(/\d/);
  });
});
