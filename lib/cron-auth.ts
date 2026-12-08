import { timingSafeEqual } from "node:crypto";

/** A Vercel Cron request carries "Authorization: Bearer <CRON_SECRET>". Constant-time. Pure. */
export function cronAuthorized(header: string | null, secret: string | undefined): boolean {
  const s = secret?.trim();
  if (!s || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${s}`);
  return a.length === b.length && timingSafeEqual(a, b);
}
