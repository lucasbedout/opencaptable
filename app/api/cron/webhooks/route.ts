// Webhook retry cron (vercel.json, every minute). Sends every due delivery: first attempts the
// background send missed and retries on the backoff schedule (1 min, 5 min, 30 min, 2 h, 12 h).
// Auth: Authorization: Bearer <CRON_SECRET> (Vercel Cron sends it). Without CRON_SECRET: 503.
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { companiesWithDueWebhooks } from "@/lib/webhooks/due.server";
import { deliverDue } from "@/lib/webhooks/deliver.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request, secret: string): boolean {
  const got = Buffer.from(request.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not set" }, { status: 503 });
  if (!authorized(request, secret)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const started = Date.now();
  let companies: string[];
  try {
    companies = await companiesWithDueWebhooks(50);
  } catch (e) {
    console.error("[cron webhooks]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Could not list due deliveries" }, { status: 500 });
  }
  const totals = { companies: companies.length, delivered: 0, retrying: 0, failed: 0 };
  for (const companyId of companies) {
    // Leave room before maxDuration: what is left runs on the next tick.
    if (Date.now() - started > 40_000) break;
    for (const o of await deliverDue(companyId, { limit: 25 })) {
      if (o.status === "delivered") totals.delivered++;
      else if (o.status === "pending") totals.retrying++;
      else if (o.status === "failed") totals.failed++;
    }
  }
  return NextResponse.json(totals);
}
