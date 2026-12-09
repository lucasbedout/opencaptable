// POST { name, shortName?, country?, currency? } -> create a company; the caller becomes its owner.
// Hosted mode only (self-host is one company, created on first sign-in). Rate-limited per user.
// Idempotent per name: when the caller already owns a company with this name (a double submit, or
// "Back" then "Create company" again), that company becomes the active one and no second one is made.
import { NextResponse } from "next/server";
import { limitOr429 } from "@/lib/admin-guard";
import { createCompanyWithOwner } from "@/lib/companies.server";
import { DISPOSABLE_EMAIL_MESSAGE, isDisposableEmail } from "@/lib/disposable-email.server";
import { ACTIVE_COMPANY_COOKIE, getSessionUser, isHostedMode, membershipsOf } from "@/lib/tenant";
import { recordOnboardingEvent } from "@/lib/onboarding-events.server";
import { clientIp } from "@/lib/rate-limit.server";
import { nameLinkError } from "@/lib/validation";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isHostedMode()) return NextResponse.json({ error: "This install hosts one company." }, { status: 403 });
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Account creation: no company for an owner on a temporary inbox service (Google sign-in included).
  if (isDisposableEmail(session.user.email ?? ""))
    return NextResponse.json({ error: "disposable_email", message: DISPOSABLE_EMAIL_MESSAGE }, { status: 400 });
  const limited =
    (await limitOr429(`company-create:${session.user.id}`, 5, 86400)) ?? (await limitOr429(`company-create-ip:${clientIp(request)}`, 10, 86400));
  if (limited) return limited;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 2 || name.length > 200) return NextResponse.json({ error: "Company name: 2 to 200 characters." }, { status: 400 });
  const shortName = (typeof body.shortName === "string" && body.shortName.trim() ? body.shortName.trim() : name).slice(0, 80);
  // Both names appear in invite emails: nothing a mail client would turn into a link.
  const linkError = nameLinkError(name) ?? nameLinkError(shortName);
  if (linkError) return NextResponse.json({ error: "name_has_link", message: linkError }, { status: 400 });
  const country = typeof body.country === "string" && /^[A-Za-z]{2}$/.test(body.country) ? body.country.toUpperCase() : null;
  const currency = typeof body.currency === "string" && /^[A-Za-z]{3}$/.test(body.currency) ? body.currency.toUpperCase() : "EUR";

  try {
    const owned = (await membershipsOf(session.user.id)).find(
      (m) => m.role === "owner" && m.company.name.trim().toLowerCase() === name.toLowerCase()
    );
    const company = owned
      ? { id: owned.company_id, name: owned.company.name }
      : await createCompanyWithOwner(session.user, { name, shortName, country, currency });
    await recordOnboardingEvent({ userId: session.user.id, companyId: company.id, step: "company_created", detail: owned ? "existing company reused" : null });
    const res = NextResponse.json({ company, existing: !!owned });
    res.cookies.set(ACTIVE_COMPANY_COOKIE, company.id, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
    return res;
  } catch (e) {
    console.error("[companies]", e);
    return NextResponse.json({ error: "Could not create the company." }, { status: 500 });
  }
}
