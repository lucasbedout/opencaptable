import { describe, expect, it } from "vitest";
import { AccountInput, AuthorizationInput, ClassInput, PoolInput } from "./setup";

const C = "00000000-0000-4000-8000-000000000001";

describe("AccountInput", () => {
  it("accepts an individual with no email and no login, and builds the display name", () => {
    const a = AccountInput.parse({ kind: "individual", first_name: "Camille", last_name: "Exemple" });
    expect(a).toMatchObject({ display_name: "Camille Exemple", email: null, user_id: null });
  });
  it("accepts a legal entity with its registration number and representative", () => {
    const a = AccountInput.parse({
      kind: "legal_entity",
      legal_name: "Holding Fictive SAS",
      legal_form: "SAS",
      registration_number: "000 000 000 RCS Nulle-Part",
      representative: "Dominique Test",
      address: "1 rue Imaginaire, 00000 Nulle-Part",
    });
    expect(a.display_name).toBe("Holding Fictive SAS");
  });
  it("refuses person fields on an entity and entity fields on a person", () => {
    expect(AccountInput.safeParse({ kind: "legal_entity", legal_name: "X SAS", birth_date: "1990-01-01" }).success).toBe(false);
    expect(AccountInput.safeParse({ kind: "individual", first_name: "A", registration_number: "1" }).success).toBe(false);
  });
  it("refuses unknown fields, bad dates and bad emails", () => {
    expect(AccountInput.safeParse({ kind: "individual", first_name: "A", invite: true }).success).toBe(false);
    expect(AccountInput.safeParse({ kind: "individual", first_name: "A", birth_date: "1990-02-30" }).success).toBe(false);
    expect(AccountInput.safeParse({ kind: "individual", first_name: "A", email: "nope" }).success).toBe(false);
  });
});

describe("ClassInput", () => {
  const base = { created_on: "2024-01-01" };
  it("a share class needs a nominal value and no exercise terms", () => {
    expect(ClassInput.safeParse({ ...base, code: "AO", name: "Actions ordinaires", kind: "ordinary_share", nominal_value: 0.01 }).success).toBe(true);
    expect(ClassInput.safeParse({ ...base, code: "AO", name: "Actions ordinaires", kind: "ordinary_share" }).success).toBe(false);
    expect(
      ClassInput.safeParse({ ...base, code: "AO", name: "AO", kind: "ordinary_share", nominal_value: 1, exercise_price: 2 }).success
    ).toBe(false);
  });
  it("two ABSA classes and an attached warrant class", () => {
    expect(ClassInput.safeParse({ ...base, code: "ABSA-1", name: "ABSA 2021", kind: "absa_share", nominal_value: 0.1 }).success).toBe(true);
    expect(ClassInput.safeParse({ ...base, code: "ABSA-2", name: "ABSA 2023", kind: "absa_share", nominal_value: 0.1 }).success).toBe(true);
    expect(
      ClassInput.safeParse({ ...base, code: "BSA-ABSA-1", name: "BSA attached", kind: "bsa", attached_to_class_id: C, underlying_class_id: C, exercise_ratio_numerator: 1, exercise_ratio_denominator: 1 }).success
    ).toBe(true);
    expect(ClassInput.safeParse({ ...base, code: "X", name: "X", kind: "bspce", attached_to_class_id: C }).success).toBe(false);
  });
  it("BSA AIR may leave its ratio to the conversion; a half ratio is refused", () => {
    expect(ClassInput.safeParse({ ...base, code: "AIR", name: "BSA AIR 2024", kind: "bsa_air", underlying_class_id: C }).success).toBe(true);
    expect(ClassInput.safeParse({ ...base, code: "AIR", name: "BSA AIR", kind: "bsa_air", exercise_ratio_numerator: 1 }).success).toBe(false);
    expect(ClassInput.safeParse({ ...base, code: "B", name: "BSPCE", kind: "bspce", exercise_ratio_numerator: 1, exercise_ratio_denominator: 1 }).success).toBe(false);
  });
  it("a retired class keeps its dates in order", () => {
    expect(ClassInput.safeParse({ ...base, code: "OLD", name: "Old", kind: "ordinary_share", nominal_value: 1, retired_on: "2023-12-31" }).success).toBe(false);
    expect(ClassInput.safeParse({ ...base, code: "OLD", name: "Old", kind: "ordinary_share", nominal_value: 1, retired_on: "2025-01-01" }).success).toBe(true);
  });
});

describe("pools", () => {
  it("authorizations are dated, non-zero, and may be reductions", () => {
    expect(PoolInput.safeParse({ name: "Plan BSPCE 2024", security_class_id: C }).success).toBe(true);
    expect(AuthorizationInput.safeParse({ pool_id: C, quantity: 20, authorized_on: "2024-06-01" }).success).toBe(true);
    expect(AuthorizationInput.safeParse({ pool_id: C, quantity: -5, authorized_on: "2024-06-01" }).success).toBe(true);
    expect(AuthorizationInput.safeParse({ pool_id: C, quantity: 0, authorized_on: "2024-06-01" }).success).toBe(false);
    expect(AuthorizationInput.safeParse({ pool_id: C, quantity: 1, authorized_on: "2024-06-01", expires_on: "2024-01-01" }).success).toBe(false);
  });
});
