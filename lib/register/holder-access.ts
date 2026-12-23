// Which login may open a shareholder account, and what is left to do for each holder. Pure.
// The same email is a suggestion an admin confirms; a similar name never links by itself.
import type { MemberStatus } from "@/lib/database.types";

export interface AccessMember {
  user_id: string;
  email: string;
  full_name: string | null;
  status: MemberStatus;
}

export type HolderAccess =
  /** Linked to a member who can sign in and see the account. */
  | { state: "active" | "invited" | "declined"; member: AccessMember }
  /** Not linked, but a member has the account's email. */
  | { state: "match"; member: AccessMember }
  /** Not linked, a member's name looks the same: an admin checks. */
  | { state: "check"; member: AccessMember }
  /** An email is recorded and nobody has it yet. */
  | { state: "ready"; email: string }
  | { state: "none" };

const words = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** First and last word in common, in any order ("Weber Jonas" and "Jonas Weber-Lind"). */
export function similarNames(a: string, b: string): boolean {
  const x = new Set(words(a));
  const y = words(b);
  if (x.size < 2 || new Set(y).size < 2) return false;
  return new Set(y.filter((w) => x.has(w))).size >= 2;
}

export function holderAccess(
  account: { user_id: string | null; email: string | null; display_name: string },
  members: AccessMember[],
  /** Members already linked to an account of this company. */
  linked: Set<string>
): HolderAccess {
  if (account.user_id) {
    const member = members.find((m) => m.user_id === account.user_id);
    if (member) return { state: member.status, member };
  }
  const free = members.filter((m) => !linked.has(m.user_id) && m.status !== "declined");
  const email = account.email?.trim().toLowerCase() || null;
  const same = email ? free.find((m) => m.email.toLowerCase() === email) : undefined;
  if (same) return { state: "match", member: same };
  const alike = free.filter((m) => m.full_name && similarNames(m.full_name, account.display_name));
  if (alike.length === 1) return { state: "check", member: alike[0] };
  return email ? { state: "ready", email } : { state: "none" };
}
