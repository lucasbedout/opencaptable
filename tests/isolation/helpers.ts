// Shared helpers for the tenant isolation suite. Runs ONLY against a local Supabase stack seeded
// with supabase/seed.sql (fictitious Acme and Globex). See docs/runbook.md "Isolation tests".
import { createHmac } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";

function env(...names: string[]): string {
  for (const n of names) {
    const v = process.env[n]?.trim();
    if (v) return v;
  }
  throw new Error(`Missing env ${names.join(" / ")}. Export the local stack: see docs/runbook.md "Isolation tests".`);
}

export const SUPABASE_URL = env("OCT_TEST_SUPABASE_URL", "API_URL");
export const ANON_KEY = env("OCT_TEST_ANON_KEY", "ANON_KEY");
export const SERVICE_KEY = env("OCT_TEST_SERVICE_KEY", "SERVICE_ROLE_KEY");
export const APP_URL = process.env.OCT_TEST_APP_URL?.trim() || "http://localhost:3000";

// Hard stop: this suite signs in as seed users and writes test rows. Never against a remote project.
for (const u of [SUPABASE_URL, APP_URL]) {
  const host = new URL(u).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") throw new Error(`Isolation tests only run against localhost, not ${host}`);
}

export const ACME = "aaaa0000-0000-4000-8000-00000000000a";
export const GLOBEX = "bbbb0000-0000-4000-8000-00000000000b";
export const PASSWORD = "acme-dev-only";
export const SEED_TOTP_SECRET = "OCTLOCALDEVONLYTOTPSECRETACMEXYZ";

export const PEOPLE = {
  alice: { id: "11111111-1111-4111-8111-111111111111", email: "alice@acme.test" }, // Acme owner (TOTP)
  bruno: { id: "22222222-2222-4222-8222-222222222222", email: "bruno@acme.test" }, // Acme holder
  chloe: { id: "33333333-3333-4333-8333-333333333333", email: "chloe@acme.test" }, // Acme holder
  gaston: { id: "55555555-5555-4555-8555-555555555555", email: "gaston@globex.test" }, // Globex owner (TOTP)
  helene: { id: "66666666-6666-4666-8666-666666666666", email: "helene@globex.test" }, // Globex holder
  igor: { id: "77777777-7777-4777-8777-777777777777", email: "igor@globex.test" }, // Globex holder
  zoe: { id: "88888888-8888-4888-8888-888888888888", email: "zoe@both.test" }, // holder in both
} as const;

export const GRANTS = {
  acmeBruno: "aaaaaaaa-0000-4000-8000-000000000001",
  acmeChloe: "aaaaaaaa-0000-4000-8000-000000000002",
  acmeZoe: "aaaaaaaa-0000-4000-8000-000000000004",
  globexHelene: "bbbbbbbb-0000-4000-8000-000000000001",
  globexIgor: "bbbbbbbb-0000-4000-8000-000000000002",
  globexZoe: "bbbbbbbb-0000-4000-8000-000000000003",
} as const;

export function serviceClient(): SupabaseClient {
  return createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function anonClient(): SupabaseClient {
  return createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

function base32Decode(s: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of s.replace(/=+$/, "").toUpperCase()) {
    const v = alphabet.indexOf(c);
    if (v < 0) throw new Error("bad base32");
    bits += v.toString(2).padStart(5, "0");
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits). */
export function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  const code = ((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
  return code;
}

export interface Session {
  client: SupabaseClient;
  accessToken: string;
  refreshToken: string;
  userId: string;
}

/** Sign in with the seed password; with mfa, verify the seed TOTP factor (aal2). */
export async function signIn(email: string, opts: { mfa?: boolean } = {}): Promise<Session> {
  const client = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInWithPassword({ email, password: PASSWORD });
  if (error || !data.session) throw new Error(`sign in ${email}: ${error?.message}`);
  if (opts.mfa) {
    const { data: factors, error: fErr } = await client.auth.mfa.listFactors();
    if (fErr) throw fErr;
    const factor = factors.totp[0];
    if (!factor) throw new Error(`${email} has no TOTP factor`);
    const { error: vErr } = await client.auth.mfa.challengeAndVerify({ factorId: factor.id, code: totp(SEED_TOTP_SECRET) });
    if (vErr) throw new Error(`mfa ${email}: ${vErr.message}`);
  }
  const { data: s } = await client.auth.getSession();
  if (!s.session) throw new Error("no session");
  return { client, accessToken: s.session.access_token, refreshToken: s.session.refresh_token, userId: s.session.user.id };
}

/** The Cookie header @supabase/ssr would set for this session in the app (chunked if needed). */
export async function sessionCookie(session: Session, activeCompany?: string): Promise<string> {
  let jar: { name: string; value: string }[] = [];
  const ssr = createServerClient(SUPABASE_URL, ANON_KEY, {
    cookies: {
      getAll: () => jar,
      setAll: (cookies) => {
        for (const c of cookies) {
          jar = jar.filter((x) => x.name !== c.name);
          if (c.value) jar.push({ name: c.name, value: c.value });
        }
      },
    },
  });
  const { error } = await ssr.auth.setSession({ access_token: session.accessToken, refresh_token: session.refreshToken });
  if (error) throw error;
  const all = [...jar];
  if (activeCompany) all.push({ name: "oct_company", value: activeCompany });
  return all.map((c) => `${c.name}=${c.value}`).join("; ");
}

/** Call the app with a session cookie and a same-origin Origin header (CSRF check). */
export async function appFetch(path: string, init: RequestInit & { cookie?: string; bearer?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.bearer) headers.set("authorization", `Bearer ${init.bearer}`);
  // FormData sets its own multipart content type (with the boundary).
  if (init.body && !(init.body instanceof FormData) && !headers.has("content-type")) headers.set("content-type", "application/json");
  headers.set("origin", APP_URL);
  return fetch(`${APP_URL}${path}`, { ...init, headers, redirect: "manual" });
}
