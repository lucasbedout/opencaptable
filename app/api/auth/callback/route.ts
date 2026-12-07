import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { confirmPagePath, safeNext } from "@/lib/auth-redirect";
import { finishSignIn } from "@/lib/auth-flow.server";

// GET /api/auth/callback
//   ?token_hash=&type=  (magic link, invite): never verified here. A GET can come from an email
//                       scanner or a link preview, and verifying would burn the one-time token.
//                       It redirects to /auth/confirm, where the person presses "Continue" (POST).
//   ?code=              (PKCE magic link, Google OAuth): exchanged here, the code is bound to
//                       this browser's verifier cookie, so a scanner cannot use it.
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = safeNext(searchParams.get("next"));

  if (searchParams.get("token_hash")) {
    const confirm = confirmPagePath(searchParams);
    if (!confirm) return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent("This link is not valid. Ask for a new one.")}`);
    return NextResponse.redirect(`${origin}${confirm}`, 303);
  }

  if (!code) return NextResponse.redirect(`${origin}/login?error=auth_failed`);

  const supabase = await createClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(error?.message ?? "auth_failed")}`);

  const result = await finishSignIn(supabase, data.user, next);
  if ("refusal" in result) return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(result.refusal)}`);
  return NextResponse.redirect(`${origin}${result.path}`);
}
