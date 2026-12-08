// POST /api/ops/encrypt-existing[?company=<uuid>]: one-off backfill after DATA_ENCRYPTION_KEY is set
// (docs/encryption.md). Encrypts every cap-table value and file written before, company by company.
// Protected like the cron routes: "Authorization: Bearer <CRON_SECRET>", constant-time. Safe to run
// twice and to resume after a crash (values already encrypted are skipped, nothing is deleted).
// Answers counts only, never a value.
import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron-auth";
import { encryptExisting } from "@/lib/encrypt-existing.server";
import { encryptionEnabled } from "@/lib/field-crypto.server";
import { UUID_RE } from "@/lib/tenant-db";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  if (!process.env.CRON_SECRET?.trim())
    return NextResponse.json({ error: "Not configured: set CRON_SECRET." }, { status: 503, headers: NO_STORE });
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET))
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  if (!encryptionEnabled())
    return NextResponse.json({ error: "DATA_ENCRYPTION_KEY is not set: nothing to encrypt with." }, { status: 409, headers: NO_STORE });
  const company = new URL(request.url).searchParams.get("company");
  if (company !== null && !UUID_RE.test(company)) return NextResponse.json({ error: "company must be a uuid" }, { status: 400, headers: NO_STORE });
  try {
    const r = await encryptExisting(company ? { companyId: company } : {});
    return NextResponse.json({ ok: r.failed === 0, ...r }, { headers: NO_STORE });
  } catch (e) {
    console.error("[encrypt-existing]", e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, error: "Backfill failed: see the server log." }, { status: 500, headers: NO_STORE });
  }
}
