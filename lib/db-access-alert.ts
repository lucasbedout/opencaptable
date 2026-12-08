// Pure helpers for the direct-database-access alert (see supabase/migrations/20261208020000).
import { timingSafeEqual } from "node:crypto";

export function bearerMatches(header: string | null, secret: string | undefined): boolean {
  const s = secret?.trim();
  if (!s || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${s}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").slice(0, max) : "");

export function dbAccessAlertText(body: unknown): string {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const role = clean(b.role, 40) || "postgres";
  const app = clean(b.application, 120) || "unknown client";
  const at = clean(b.at, 60) || new Date().toISOString();
  return [
    "Direct access to the OpenCaptable production database",
    `Role: ${role}`,
    `Client: ${app}`,
    `At: ${at}`,
    "This is a login outside the app (Supabase dashboard, SQL editor, Management API, CLI or psql).",
    "If it was not you or someone you asked, rotate the database password and review private.db_access_log.",
    "At most one email every 10 minutes; every login is in private.db_access_log.",
  ].join("\n");
}
