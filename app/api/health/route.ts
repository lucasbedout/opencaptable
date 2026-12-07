import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

// For an uptime monitor: 200 when the app and the database answer, 503 otherwise. Returns no data.
export async function GET() {
  const started = Date.now();
  const { error } = await createAdminClient().from("companies").select("id", { count: "exact", head: true }).limit(1);
  const body = { ok: !error, db: error ? "down" : "ok", ms: Date.now() - started, release: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null };
  return NextResponse.json(body, { status: error ? 503 : 200, headers: { "Cache-Control": "no-store" } });
}
