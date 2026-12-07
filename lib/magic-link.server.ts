import "server-only";
import { createClient } from "@supabase/supabase-js";
import { appConfig } from "@/lib/app-config";

/**
 * Send a Supabase magic link from the server (anon key, no session). Callers rate-limit first.
 * `createUser: false` for invites: the login was created by the inviting company already.
 */
export async function sendMagicLink(email: string, opts: { next?: string; createUser?: boolean } = {}): Promise<string | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return "Supabase is not configured";
  const supabase = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const next = opts.next && opts.next.startsWith("/") && !opts.next.startsWith("//") ? opts.next : "/dashboard";
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: `${appConfig().appUrl.replace(/\/$/, "")}/api/auth/callback?next=${encodeURIComponent(next)}`,
      shouldCreateUser: opts.createUser ?? true,
    },
  });
  return error ? error.message : null;
}
