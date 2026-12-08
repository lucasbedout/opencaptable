// GET or POST /logout -> sign out server-side, clear the session cookies, go to /login.
// Works even when the page that links here is broken (no client JavaScript needed).
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { ACTIVE_COMPANY_COOKIE } from "@/lib/tenant";
import { isSessionCookie, LOGOUT_REVOKE_TIMEOUT_MS, settleWithin } from "@/lib/auth-redirect";

export const dynamic = "force-dynamic";

async function logout(request: Request) {
  const { origin } = new URL(request.url);
  try {
    const supabase = await createClient();
    // Local scope: this browser only. Revoking the refresh token is a call to Supabase Auth; it is
    // bounded so a slow or stuck call can never hold the redirect (sign-out used to spin > 45 s).
    // The cookies are cleared below whatever happens.
    const outcome = await settleWithin(supabase.auth.signOut({ scope: "local" }), LOGOUT_REVOKE_TIMEOUT_MS);
    if (outcome === "timeout") console.warn("[logout] session revoke timed out, cookies cleared anyway");
  } catch (e) {
    console.error("[logout]", e);
  }
  // 303: a POST becomes a GET on /login. Clear every auth cookie whatever signOut did.
  const res = NextResponse.redirect(`${origin}/login`, 303);
  const store = await cookies();
  for (const c of store.getAll()) {
    if (isSessionCookie(c.name)) res.cookies.set(c.name, "", { path: "/", maxAge: 0 });
  }
  res.cookies.set(ACTIVE_COMPANY_COOKIE, "", { path: "/", maxAge: 0 });
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export const GET = logout;
export const POST = logout;
