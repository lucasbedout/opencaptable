import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { helpRedirectTarget } from "@/lib/public-help";
import { csrfAllowed } from "@/lib/csrf";
import { missingRequiredEnv, notConfiguredHtml, notConfiguredMessage } from "@/lib/env";
import { skipsSessionRefresh } from "@/lib/auth-redirect";

// Allowed origins for CSRF protection
const getAllowedOrigins = () => {
  // NEXT_PUBLIC_APP_URL is the canonical origin. EXTRA_ALLOWED_ORIGINS (comma-separated) covers
  // other domains that serve the same deployment.
  const origins = [
    process.env.NEXT_PUBLIC_APP_URL,
    ...(process.env.EXTRA_ALLOWED_ORIGINS ?? "").split(","),
    ...(process.env.NODE_ENV === "production" ? [] : ["http://localhost:3000", "http://localhost:3001"]),
  ]
    .map((o) => o?.replace(/\\n/g, "").trim())
    .filter(Boolean);

  // Add Vercel deployment URLs
  if (process.env.VERCEL_URL) {
    origins.push(`https://${process.env.VERCEL_URL}`);
  }

  // Normalise to bare origins ("https://host[:port]") so the exact match below works
  // even if NEXT_PUBLIC_APP_URL carries a path or trailing slash.
  return origins.map((o) => {
    try {
      return new URL(o as string).origin;
    } catch {
      return o as string;
    }
  });
};

// Agent and cron routes authenticate with a bearer token (no cookies), so they are neither
// CSRF-exposed nor in need of a Supabase session refresh.
const AGENT_PATHS = ["/api/mcp", "/api/agent/", "/api/cron/", "/api/ops/"];

// Form endpoints: posted by a page, never called as an API. A refused request gets a redirect to
// /login with the reason, whatever the client (a browser that sends Origin: null without
// Sec-Fetch-Mode, a script), never raw JSON (R2-13).
const FORM_PATHS = ["/api/auth/confirm"];

/** R2-11: a 503 naming the missing variables (never their values) instead of a crash. */
export function notConfiguredResponse(path: string, missing: string[]): NextResponse {
  const headers = { "Cache-Control": "no-store", "Retry-After": "300" };
  if (path.startsWith("/api/"))
    return NextResponse.json({ ok: false, error: notConfiguredMessage(missing), missing }, { status: 503, headers });
  return new NextResponse(notConfiguredHtml(missing), { status: 503, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}

export async function updateSession(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const missing = missingRequiredEnv();
  if (missing.length) return notConfiguredResponse(path, missing);
  if (AGENT_PATHS.some((p) => path === p || path.startsWith(p))) {
    return NextResponse.next({ request });
  }
  // Sign-out: no session refresh first (it could hang or re-set the cookies /logout clears).
  // /logout is a GET-only navigation in the UI; a POST still goes through the CSRF check below.
  if (skipsSessionRefresh(path) && request.method === "GET") {
    return NextResponse.next({ request });
  }

  // Hosted: the help center lives on the public site. Redirect before any session work.
  const helpTarget = helpRedirectTarget(path, request.nextUrl.search);
  if (helpTarget) return NextResponse.redirect(helpTarget, 308);

  // CSRF Protection for mutation requests
  const method = request.method;
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    const origin = request.headers.get("origin");
    // Exact origin match (a prefix match let "https://equity.example.com.evil.com" through), or a
    // same-origin request per the browser's own Sec-Fetch-Site header. See lib/csrf.ts.
    if (!csrfAllowed(origin, request.headers.get("sec-fetch-site"), getAllowedOrigins())) {
      // A refused form post (a page navigation) gets a readable page, not raw JSON.
      if (request.headers.get("sec-fetch-mode") === "navigate" || FORM_PATHS.includes(path)) {
        const url = new URL("/login", request.url);
        url.searchParams.set("error", "This request was blocked for your safety. Open your sign-in link again.");
        return NextResponse.redirect(url, 303);
      }
      return NextResponse.json(
        { error: "CSRF validation failed" },
        { status: 403 }
      );
    }
  }

  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // The help center and admin pages are for logged-in team members only. Dashboard and API routes
  // enforce auth themselves; these pages are static, so gate them here.
  const PRIVATE_PAGES = ["/help", "/admin"];
  if (!user && PRIVATE_PAGES.some((p) => path === p || path.startsWith(`${p}/`))) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}
