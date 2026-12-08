// GET /api/cron/cleanup-staging: daily cleanup of abandoned import uploads (vercel.json "crons").
// Vercel Cron calls it with "Authorization: Bearer <CRON_SECRET>". Without CRON_SECRET set the route is
// off (503); a wrong or missing secret is a 401. Deletes only "<company>/staging/<sha256>.<ext>" objects
// older than 30 days whose hash is no document of that company. Never touches documents.
// See lib/staging-cleanup.server.ts and docs/runbook.md "Staged import files".
import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron-auth";
import { cleanupAllStaging } from "@/lib/staging-cleanup.server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET?.trim())
    return NextResponse.json({ error: "Cron is not configured: set CRON_SECRET." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET))
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  try {
    const r = await cleanupAllStaging();
    return NextResponse.json({ ok: r.failed === 0, ...r }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[cleanup-staging]", e);
    return NextResponse.json({ ok: false, error: "Cleanup failed" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
