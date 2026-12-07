import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { helpRedirectTarget } from "@/lib/public-help";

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

// Agent routes authenticate with a bearer token (no cookies), so they are neither
// CSRF-exposed nor in need of a Supabase session refresh.
const AGENT_PATHS = ["/api/mcp", "/api/agent/"];

export async function updateSession(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (AGENT_PATHS.some((p) => path === p || path.startsWith(p))) {
    return NextResponse.next({ request });
  }

  // Hosted: the help center lives on the public site. Redirect before any session work.
  const helpTarget = helpRedirectTarget(path, request.nextUrl.search);
  if (helpTarget) return NextResponse.redirect(helpTarget, 308);

  // CSRF Protection for mutation requests
  const method = request.method;
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    const origin = request.headers.get("origin");
    const allowedOrigins = getAllowedOrigins();

    // Exact origin match. (A prefix match let "https://equity.example.com.evil.com"
    // through.) Same-origin requests without an Origin header are allowed.
    if (origin && !allowedOrigins.includes(origin)) {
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
