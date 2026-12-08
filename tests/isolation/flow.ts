// Browser-like helpers for the hosted onboarding tests: a cookie jar, magic-link sign-in through the
// local mail catcher, and what /mfa does in the browser (enroll + verify TOTP). Local stack only.
import { expect } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { ANON_KEY, APP_URL, SUPABASE_URL, sessionCookie, totp } from "./helpers";

const MAILPIT = process.env.OCT_TEST_MAIL_URL?.trim() || process.env.MAILPIT_URL?.trim() || process.env.INBUCKET_URL?.trim() || "http://127.0.0.1:56324";
const IP = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

export class Jar {
  cookies = new Map<string, string>();
  take(r: Response) {
    for (const c of r.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      const name = pair.slice(0, i);
      const value = pair.slice(i + 1);
      if (!value || /max-age=0/i.test(c)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

export async function call(jar: Jar, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cookie", jar.header());
  headers.set("origin", APP_URL);
  headers.set("x-forwarded-for", IP());
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  const r = await fetch(`${APP_URL}${path}`, { ...init, headers, redirect: "manual" });
  jar.take(r);
  return r;
}

export async function latestLink(email: string, after: number): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
    const d = (await r.json()) as { messages?: { ID: string; Created: string }[] };
    const msg = (d.messages ?? []).find((m) => Date.parse(m.Created) >= after - 2000);
    if (msg) {
      const full = (await (await fetch(`${MAILPIT}/api/v1/message/${msg.ID}`)).json()) as { HTML: string; Text: string };
      const href = /href="([^"]+)"/.exec(full.HTML)?.[1];
      if (href) return href.replace(/&amp;/g, "&");
    }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`no email for ${email}`);
}

/** Request a magic link, open it: returns a jar holding the session cookies, and where it landed. */
export async function signInByEmail(email: string, next: string) {
  const jar = new Jar();
  const t = Date.now();
  const r = await call(jar, "/api/auth/magic-link", { method: "POST", body: JSON.stringify({ email, next }) });
  expect(r.status).toBe(200);
  const link = await latestLink(email, t);
  expect(link.startsWith(`${APP_URL}/api/auth/callback?next=`)).toBe(true);
  // GET on the link never signs in (email scanners would burn it): it lands on the confirm page.
  const cb = await call(jar, link.slice(APP_URL.length));
  expect(cb.status).toBe(303);
  const confirmUrl = new URL(cb.headers.get("location")!, APP_URL);
  expect(confirmUrl.pathname).toBe("/auth/confirm");
  expect(jar.header()).not.toMatch(/sb-.*-auth-token/);
  // The Continue button POSTs the token.
  const form = new URLSearchParams({
    token_hash: confirmUrl.searchParams.get("token_hash")!,
    type: confirmUrl.searchParams.get("type")!,
    next: confirmUrl.searchParams.get("next")!,
  });
  const done = await call(jar, "/api/auth/confirm", {
    method: "POST",
    body: form,
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  expect(done.status).toBe(303);
  return { jar, landed: new URL(done.headers.get("location")!, APP_URL).pathname };
}

/** What /mfa does in the browser: enroll a TOTP factor and verify it, giving an aal2 session. */
export async function enrollTotp(jar: Jar, run: string) {
  const raw = [...jar.cookies].filter(([k]) => /^sb-.*-auth-token(\.\d+)?$/.test(k)).sort().map(([, v]) => v).join("");
  const session = JSON.parse(Buffer.from(raw.replace(/^base64-/, ""), "base64").toString("utf8"));
  const sb = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  await sb.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
  const { data: enrolled, error } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: `e2e-${run}` });
  if (error) throw error;
  const { error: vErr } = await sb.auth.mfa.challengeAndVerify({ factorId: enrolled.id, code: totp(enrolled.totp.secret) });
  if (vErr) throw vErr;
  const { data: s } = await sb.auth.getSession();
  const cookie = await sessionCookie({ client: sb, accessToken: s.session!.access_token, refreshToken: s.session!.refresh_token, userId: s.session!.user.id });
  const company = jar.cookies.get("oct_company");
  const fresh = new Jar();
  for (const part of cookie.split("; ")) {
    const i = part.indexOf("=");
    fresh.cookies.set(part.slice(0, i), part.slice(i + 1));
  }
  if (company) fresh.cookies.set("oct_company", company);
  return fresh;
}

