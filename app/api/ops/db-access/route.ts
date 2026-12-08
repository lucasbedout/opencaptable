import { NextResponse } from "next/server";
import { bearerMatches, dbAccessAlertText } from "@/lib/db-access-alert";
import { sendAlert } from "@/lib/monitoring.server";
import { rateLimit } from "@/lib/rate-limit.server";

export const dynamic = "force-dynamic";

// Called by the database (private.on_login, through pg_net) when someone logs in as `postgres`
// outside the app. Emails ALERT_EMAIL, at most once every 10 minutes. Protected by DB_ALERT_SECRET.
export async function POST(request: Request) {
  if (!bearerMatches(request.headers.get("authorization"), process.env.DB_ALERT_SECRET))
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  // One email per 10 minutes; every login is still logged in the database.
  const send = await rateLimit("db-access-alert", 1, 600).catch(() => true);
  if (send) await sendAlert(dbAccessAlertText(body));
  return NextResponse.json({ ok: true, emailed: send });
}
