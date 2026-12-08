// Grants of the active company (owner / admin only). Every query goes through ctx.db, pinned to
// the company: an id from another company matches nothing and returns 404.
//   GET                         -> active grants with holder name/email and position today (vested,
//                                  exercised, remaining), plus pool usage computed from the grants
//   POST  { userId, grantDate, shares, equityType, strikePrice?, status?, grantReference? }
//                               strikePrice: > 0; empty = the strike tier of grantDate, 400 without tiers
//   PATCH { id, status }
//   DELETE ?id=                 -> cancel (never hard-deleted)
import { NextResponse } from "next/server";
import { requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { resolveManualStrike } from "@/lib/vesting-defaults";
import { getCompanyFacts } from "@/lib/company-facts.server";
import type { DbAllocation } from "@/lib/database.types";
import { pendingExerciseAmount } from "@/lib/pending-exercise";
import { grantPosition } from "@/lib/allocations";
import { poolUsage } from "@/lib/company-facts-pool";
import { checkDate, normalizeName, parseShareCount } from "@/lib/validation";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const db = auth.ctx.db;
  const [{ data, error }, { data: members }, facts] = await Promise.all([
    db.from("allocations").select("*").is("cancelled_at", null).order("grant_date", { ascending: false }),
    db.from("company_members").select("user_id, email, full_name"),
    getCompanyFacts(auth.ctx.companyId),
  ]);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const people = new Map((members ?? []).map((m) => [m.user_id, m]));
  const rows = data as DbAllocation[];

  const allocations = rows.map((allocation) => {
    const person = people.get(allocation.user_id);
    const position = grantPosition(allocation, facts);
    return {
      id: allocation.id,
      userId: allocation.user_id,
      grantDate: allocation.grant_date,
      shares: allocation.shares,
      equityType: allocation.equity_type,
      strikePrice: allocation.strike_price,
      status: allocation.status,
      grantReference: allocation.grant_reference,
      pendingExerciseShares: allocation.pending_exercise_shares ?? 0,
      pendingExerciseDate: allocation.pending_exercise_date ?? null,
      pendingExerciseNote: allocation.pending_exercise_note ?? null,
      pendingExerciseAmount: pendingExerciseAmount(allocation.pending_exercise_shares ?? 0, Number(allocation.strike_price)),
      vestingStartDate: allocation.vesting_start_date ?? allocation.grant_date,
      terminationDate: allocation.termination_date ?? null,
      vestedShares: position.vested,
      exercisedShares: position.exercised,
      lapsedShares: position.lapsed,
      forfeitedShares: position.forfeited,
      remainingShares: position.remaining,
      sourceDocument: allocation.source_document,
      verifiedAt: allocation.verified_at,
      updatedBy: allocation.updated_by,
      createdAt: allocation.created_at,
      updatedAt: allocation.updated_at,
      user: person ? { id: person.user_id, email: person.email, fullName: person.full_name } : null,
    };
  });
  return NextResponse.json({ allocations, pool: poolUsage(rows, facts) });
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const { userId, grantDate, shares, equityType, strikePrice, status, grantReference } = body;
  if (typeof userId !== "string" || !UUID_RE.test(userId) || typeof grantDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(grantDate) || !shares || !equityType)
    return NextResponse.json({ error: "userId, grantDate, shares, and equityType are required" }, { status: 400 });
  if (equityType !== "BSPCE" && equityType !== "BSA" && equityType !== "SO")
    return NextResponse.json({ error: "equityType must be BSPCE, BSA, or SO" }, { status: 400 });
  if (status !== undefined && status !== "signed" && status !== "promised")
    return NextResponse.json({ error: "status must be signed or promised" }, { status: 400 });
  // 1 to 2,147,483,647 (int4), no partial parse: a clear 400, never a database failure.
  const parsedShares = parseShareCount(shares);
  if ("error" in parsedShares) return NextResponse.json({ error: parsedShares.error }, { status: 400 });
  const sharesNum = parsedShares.value;
  const dateError = checkDate(grantDate, "grantDate");
  if (dateError) return NextResponse.json({ error: dateError }, { status: 400 });

  const db = auth.ctx.db;
  // The holder must be a member of THIS company (the composite foreign key enforces it too).
  const { data: member } = await db.from("company_members").select("user_id").eq("user_id", userId).maybeSingle();
  if (!member) return NextResponse.json({ error: "User not found" }, { status: 404 });

  const facts = await getCompanyFacts(auth.ctx.companyId);
  // Strike: the admin's value, else the company's tier for the grant date. Never 0.
  const strike = resolveManualStrike(strikePrice, grantDate, facts);
  if ("error" in strike) return NextResponse.json({ error: strike.error }, { status: 400 });
  const { data, error } = await db
    .from("allocations")
    .insert({
      user_id: userId,
      grant_date: grantDate,
      shares: sharesNum,
      equity_type: equityType,
      strike_price: strike.strike,
      vesting_start_date: grantDate,
      status: (status as "signed" | "promised" | undefined) ?? "signed",
      grant_reference: typeof grantReference === "string" ? normalizeName(grantReference) || null : null,
      updated_by: auth.actor,
      changed_via: "admin-ui",
      change_reason: "Added from admin UI",
    })
    .select()
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const a = data as DbAllocation;
  return NextResponse.json({
    allocation: {
      id: a.id,
      userId: a.user_id,
      grantDate: a.grant_date,
      shares: a.shares,
      equityType: a.equity_type,
      strikePrice: a.strike_price,
      status: a.status,
      grantReference: a.grant_reference,
    },
  });
}

export async function DELETE(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Invalid allocation ID format" }, { status: 400 });

  // Never hard-delete equity: cancel it. The DB audit trigger records who and when.
  const { data, error } = await auth.ctx.db
    .from("allocations")
    .update({
      cancelled_at: new Date().toISOString().slice(0, 10),
      updated_by: auth.actor,
      changed_via: "admin-ui",
      change_reason: "Cancelled from admin UI",
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .is("cancelled_at", null)
    .select("id, shares, equity_type, grant_reference");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const a = data?.[0];
  if (!a) return NextResponse.json({ error: "Allocation not found" }, { status: 404 });
  return NextResponse.json({
    success: true,
    deleted: { id: a.id, shares: a.shares, equityType: a.equity_type, grantReference: a.grant_reference },
  });
}

export async function PATCH(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  let body: { id?: unknown; status?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const id = typeof body.id === "string" && UUID_RE.test(body.id) ? body.id : null;
  if (!id || (body.status !== "signed" && body.status !== "promised"))
    return NextResponse.json({ error: "id and status (signed | promised) are required" }, { status: 400 });

  const { data, error } = await auth.ctx.db
    .from("allocations")
    .update({
      status: body.status,
      updated_by: auth.actor,
      changed_via: "admin-ui",
      change_reason: `Status set to ${body.status} from admin UI`,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .select();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data?.length) return NextResponse.json({ error: "Allocation not found" }, { status: 404 });
  return NextResponse.json({ allocation: data[0] });
}
