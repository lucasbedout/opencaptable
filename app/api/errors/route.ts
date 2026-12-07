import { NextResponse } from "next/server";
import { cleanErrorInput } from "@/lib/monitoring";
import { recordError } from "@/lib/monitoring.server";
import { clientIp, rateLimit } from "@/lib/rate-limit.server";

export const dynamic = "force-dynamic";

// Browser errors from the error screens (components/errors/error-screen.tsx, app/global-error.tsx).
// No auth needed (a broken page may have no session), so: small bodies only, rate-limited per IP,
// scrubbed before storage. Always 204, so it never tells a caller anything.
export async function POST(request: Request) {
  const text = await request.text().catch(() => "");
  if (text.length > 8_000) return new NextResponse(null, { status: 204 });
  if (!(await rateLimit(`client-errors:${clientIp(request)}`, 10, 60))) return new NextResponse(null, { status: 204 });
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    return new NextResponse(null, { status: 204 });
  }
  const input = cleanErrorInput({ ...(body as object), userAgent: request.headers.get("user-agent") }, "client");
  if (input) await recordError(input);
  return new NextResponse(null, { status: 204 });
}
