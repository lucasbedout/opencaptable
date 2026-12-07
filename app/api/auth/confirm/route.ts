import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { parseOtpType, safeNext } from "@/lib/auth-redirect";
import { finishSignIn } from "@/lib/auth-flow.server";

export const dynamic = "force-dynamic";

// POST /api/auth/confirm (form from /auth/confirm) -> verify the one-time token, then redirect.
// Only this POST consumes the token; a GET on the link never does (see /api/auth/callback).
// CSRF: the middleware refuses cross-origin POSTs.
export async function POST(request: Request) {
  const { origin } = new URL(request.url);
  const fail = (msg: string) => NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(msg)}`, 303);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail("This link is not valid. Ask for a new one.");
  }
  const tokenHash = form.get("token_hash");
  const type = parseOtpType(typeof form.get("type") === "string" ? (form.get("type") as string) : null);
  const next = safeNext(typeof form.get("next") === "string" ? (form.get("next") as string) : null);
  if (typeof tokenHash !== "string" || !tokenHash || tokenHash.length > 512 || !type)
    return fail("This link is not valid. Ask for a new one.");

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
  if (error || !data.user) return fail(error?.message ?? "This link has expired. Ask for a new one.");

  const result = await finishSignIn(supabase, data.user, next);
  if ("refusal" in result) return fail(result.refusal);
  // 303: the browser follows with a GET.
  return NextResponse.redirect(`${origin}${result.path}`, 303);
}

export function GET(request: Request) {
  // Never verify on GET. Send people back to the confirm page with the same query.
  const url = new URL(request.url);
  return NextResponse.redirect(`${url.origin}/auth/confirm${url.search}`, 303);
}
