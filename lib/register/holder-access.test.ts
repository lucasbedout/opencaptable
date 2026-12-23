import { describe, expect, it } from "vitest";
import { holderAccess, similarNames, type AccessMember } from "./holder-access";

const m = (user_id: string, email: string, full_name: string | null = null, status: AccessMember["status"] = "active"): AccessMember => ({ user_id, email, full_name, status });
const account = (x: object = {}) => ({ user_id: null, email: null, display_name: "Inès Morel", ...x });

describe("holderAccess", () => {
  it("reports the linked member's status", () => {
    expect(holderAccess(account({ user_id: "u1" }), [m("u1", "ines@northwind.example", null, "invited")], new Set(["u1"]))).toMatchObject({ state: "invited" });
  });
  it("suggests the same email, whatever its case, before a similar name", () => {
    const members = [m("u1", "other@northwind.example", "Ines Morel"), m("u2", "Ines@Northwind.example")];
    expect(holderAccess(account({ email: "ines@northwind.example" }), members, new Set())).toMatchObject({ state: "match", member: { user_id: "u2" } });
  });
  it("never suggests a member already linked to another account, or one who declined", () => {
    const members = [m("u1", "ines@northwind.example"), m("u2", "b@northwind.example", "Ines Morel", "declined")];
    expect(holderAccess(account({ email: "ines@northwind.example" }), members, new Set(["u1"]))).toEqual({ state: "ready", email: "ines@northwind.example" });
  });
  it("asks to check one similar name, and suggests nobody when two people match", () => {
    expect(holderAccess(account(), [m("u1", "a@x.example", "MOREL Ines")], new Set())).toMatchObject({ state: "check" });
    expect(holderAccess(account(), [m("u1", "a@x.example", "Ines Morel"), m("u2", "b@x.example", "Inès Morel")], new Set())).toEqual({ state: "none" });
  });
  it("needs two names in common", () => {
    expect(similarNames("Jonas Weber-Lind", "Weber Jonas")).toBe(true);
    expect(similarNames("Jonas Weber", "Jonas Lind")).toBe(false);
    expect(similarNames("Jonas", "Jonas")).toBe(false);
  });
});
