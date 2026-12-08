// POST { email, next? } -> send a sign-in (or sign-up) magic link. Rate-limited per IP and per email.
// Hosted: anyone may get a link (what they see depends on memberships). Self-host: the domain
// allow-list still applies to new people; the callback decides for good. A temporary inbox address
// without a login is refused (no new accounts there).
import { NextResponse } from "next/server";
import { limitOr429 } from "@/lib/admin-guard";
import { mayRequestLink } from "@/lib/auth-config";
import { findLoginByEmail, normalizeEmail } from "@/lib/accounts.server";
import { DISPOSABLE_EMAIL_MESSAGE, isDisposableEmail } from "@/lib/disposable-email.server";
import { sendMagicLink } from "@/lib/magic-link.server";
import { clientIp } from "@/lib/rate-limit.server";
import { isHostedMode } from "@/lib/tenant";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let body: { email?: unknown; next?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const email = normalizeEmail(body.email);
  if (!email) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });

  const ip = clientIp(request);
  const limited = (await limitOr429(`magic-ip:${ip}`, 10, 600)) ?? (await limitOr429(`magic-email:${email}`, 5, 3600));
  if (limited) return limited;

  if (!isHostedMode() && !mayRequestLink(email))
    return NextResponse.json({ error: "This address cannot sign in here." }, { status: 403 });

  // No new accounts on temporary inbox services. Someone a company already added keeps signing in.
  if (isDisposableEmail(email) && !(await findLoginByEmail(email).catch(() => null)))
    return NextResponse.json({ error: "disposable_email", message: DISPOSABLE_EMAIL_MESSAGE }, { status: 400 });

  const next = typeof body.next === "string" ? body.next : "/dashboard";
  const error = await sendMagicLink(email, { next, createUser: true });
  // Same answer whether or not the address has an account.
  if (error) console.error("[magic-link]", error);
  return NextResponse.json({ ok: true });
}
