import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { missingRequiredEnv, notConfiguredMessage } from "@/lib/env";

export const dynamic = "force-dynamic";

// For an uptime monitor: 200 when the app and the database answer, 503 otherwise. Returns no data.
// Missing required env (R2-11): 503 with the variable names only, never their values.
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  const release = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null;
  const missing = missingRequiredEnv();
  if (missing.length)
    return NextResponse.json({ ok: false, db: "unknown", error: notConfiguredMessage(missing), missing, release }, { status: 503, headers });
  const started = Date.now();
  let error: unknown = null;
  try {
    ({ error } = await createAdminClient().from("companies").select("id", { count: "exact", head: true }).limit(1));
  } catch (e) {
    error = e;
  }
  const body = { ok: !error, db: error ? "down" : "ok", ms: Date.now() - started, release };
  return NextResponse.json(body, { status: error ? 503 : 200, headers });
}
