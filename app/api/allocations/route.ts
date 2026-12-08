import { NextResponse } from "next/server";
import { dbErrorResponse } from "@/lib/api-errors";
import { createClient } from "@/lib/supabase/server";
import { getCompanyContext } from "@/lib/tenant";
import type { DbAllocation } from "@/lib/database.types";
import { dbToApi } from "@/lib/allocations";
import { codecFrom } from "@/lib/field-codec.server";

// GET /api/allocations - the caller's own grants in the active company.
// Read with the caller's own session, so RLS applies on top of the explicit filters (own rows,
// company the caller belongs to). Allocations are admin-issued: writes live in /api/admin/allocations
// and in the agent tools, never here.
export async function GET() {
  const ctx = await getCompanyContext();
  if (!ctx) {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    return NextResponse.json({ error: user ? "no_company" : "Unauthorized" }, { status: user ? 403 : 401 });
  }
  // The caller's own session (RLS), with the field codec: values are decrypted for this company.
  const supabase = codecFrom(await createClient(), ctx.companyId);
  const { data, error } = await supabase
    .from("allocations")
    .select("*")
    .eq("company_id", ctx.companyId)
    .eq("user_id", ctx.user.id)
    .is("cancelled_at", null)
    .order("grant_date", { ascending: true });
  if (error) return dbErrorResponse("allocations", error);

  // Cancelled grants are history only; they never reach the dashboard.
  return NextResponse.json({ allocations: (data as DbAllocation[]).map(dbToApi) });
}

const ADMIN_ONLY = () =>
  NextResponse.json({ error: "Allocations are managed by an administrator (/api/admin/allocations)." }, { status: 403 });

export async function POST() {
  return ADMIN_ONLY();
}
export async function PUT() {
  return ADMIN_ONLY();
}
export async function DELETE() {
  return ADMIN_ONLY();
}
