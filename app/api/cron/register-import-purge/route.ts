// Daily expiry of register import staging (vercel.json cron). Needs CRON_SECRET; Vercel Cron sends
// it as a bearer token. Removes the encrypted staging copies and staged rows of every batch past
// staging_expires_at, in every company; kept originals (documents) are not touched.
// Logs counts only.
import { NextResponse } from "next/server";
import { isCronRequest, purgeAllExpiredStaging } from "@/lib/register/import/expiry.server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "CRON_SECRET is not set" }, { status: 503 });
  if (!isCronRequest(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const r = await purgeAllExpiredStaging();
    console.info("[cron register-import-purge]", JSON.stringify(r));
    return NextResponse.json(r, { status: r.failed ? 500 : 200 });
  } catch (e) {
    console.error("[cron register-import-purge]", e instanceof Error ? e.name : "error");
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
