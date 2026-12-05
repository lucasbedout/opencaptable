import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStrikePrice, parseDateOnly } from "@/lib/calculations";
import { getCompanyFacts } from "@/lib/company-facts.server";
import type { Database } from "@/lib/database.types";
import { pendingExerciseAmount } from "@/lib/pending-exercise";

type DbAllocation = Database["public"]["Tables"]["allocations"]["Row"];
type Profile = Database["public"]["Tables"]["profiles"]["Row"];

interface AllocationWithProfile extends DbAllocation {
  profiles: Pick<Profile, "id" | "email" | "full_name"> | null;
}

// GET - List all allocations with user profile info (admin only)
export async function GET() {
  const supabase = await createClient();

  // Check if user is authenticated
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Check if user is admin
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Fetch all allocations with profile info
  const { data, error } = await supabase
    .from("allocations")
    .select(`*, profiles:user_id (id, email, full_name)`)
    .is("cancelled_at", null)
    .order("grant_date", { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Transform to include user info
  const allocations = (data as AllocationWithProfile[]).map((allocation) => ({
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
    sourceDocument: allocation.source_document,
    verifiedAt: allocation.verified_at,
    updatedBy: allocation.updated_by,
    createdAt: allocation.created_at,
    updatedAt: allocation.updated_at,
    user: allocation.profiles
      ? {
          id: allocation.profiles.id,
          email: allocation.profiles.email,
          fullName: allocation.profiles.full_name,
        }
      : null,
  }));

  return NextResponse.json({ allocations });
}

// POST - Add allocation for any user (admin only)
export async function POST(request: Request) {
  const supabase = await createClient();

  // Check if user is authenticated
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Check if user is admin
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await request.json();
  const { userId, grantDate, shares, equityType, strikePrice, status, grantReference } = body;

  // Validate required fields
  if (!userId || !grantDate || !shares || !equityType) {
    return NextResponse.json(
      { error: "userId, grantDate, shares, and equityType are required" },
      { status: 400 }
    );
  }

  // Validate equityType
  if (!["BSPCE", "BSA", "SO"].includes(equityType)) {
    return NextResponse.json({ error: "equityType must be BSPCE, BSA, or SO" }, { status: 400 });
  }

  // Validate status if provided
  if (status && !["signed", "promised"].includes(status)) {
    return NextResponse.json({ error: "status must be signed or promised" }, { status: 400 });
  }

  // Use admin client for writes (bypasses RLS for writing other users' allocations)
  const adminClient = createAdminClient();

  // Check that target user exists
  const { data: targetUser } = await adminClient
    .from("profiles")
    .select("id")
    .eq("id", userId)
    .single();

  if (!targetUser) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const facts = await getCompanyFacts();

  // Insert allocation
  const { data, error } = await adminClient
    .from("allocations")
    .insert({
      user_id: userId,
      grant_date: grantDate,
      shares: parseInt(shares, 10),
      equity_type: equityType,
      // Strike price is derived from the grant date (409A cutoff) unless the admin
      // explicitly overrides it. Never a blanket hardcoded default.
      strike_price:
        typeof strikePrice === "number" && Number.isFinite(strikePrice)
          ? strikePrice
          : getStrikePrice(parseDateOnly(grantDate), facts.strikeTiers).price,
      vesting_start_date: grantDate,
      status: status ?? "signed",
      grant_reference: grantReference ?? null,
      updated_by: `admin:${user.email}`,
      changed_via: "admin-ui",
      change_reason: "Added from admin UI",
    })
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const newAllocation = data as DbAllocation;

  return NextResponse.json({
    allocation: {
      id: newAllocation.id,
      userId: newAllocation.user_id,
      grantDate: newAllocation.grant_date,
      shares: newAllocation.shares,
      equityType: newAllocation.equity_type,
      strikePrice: newAllocation.strike_price,
      status: newAllocation.status,
      grantReference: newAllocation.grant_reference,
    },
  });
}

// DELETE - Delete allocation (admin only)
export async function DELETE(request: Request) {
  const supabase = await createClient();

  // Check if user is authenticated
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Check if user is admin
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");

  if (!id) {
    return NextResponse.json({ error: "Allocation ID required" }, { status: 400 });
  }

  // Validate UUID format to prevent injection
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(id)) {
    return NextResponse.json({ error: "Invalid allocation ID format" }, { status: 400 });
  }

  // Use admin client for writes (bypasses RLS)
  const adminClient = createAdminClient();

  // First verify the allocation exists and get details for audit
  const { data: allocation, error: fetchError } = await adminClient
    .from("allocations")
    .select("id, user_id, shares, equity_type, grant_reference, profiles:user_id (email, full_name)")
    .eq("id", id)
    .single();

  if (fetchError || !allocation) {
    return NextResponse.json({ error: "Allocation not found" }, { status: 404 });
  }

  // Never hard-delete equity: cancel it. The DB audit trigger records who and when.
  const { error } = await adminClient
    .from("allocations")
    .update({
      cancelled_at: new Date().toISOString().slice(0, 10),
      updated_by: `admin:${user.email}`,
      changed_via: "admin-ui",
      change_reason: "Cancelled from admin UI",
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const allocationWithProfile = allocation as DbAllocation & { profiles: { email: string; full_name: string } | null };
  console.log(`[AUDIT] Allocation cancelled by admin ${user.email}:`, {
    deletedAt: new Date().toISOString(),
    adminId: user.id,
    adminEmail: user.email,
    allocationId: id,
    targetUser: allocationWithProfile.profiles?.email || allocation.user_id,
    shares: allocation.shares,
    equityType: allocation.equity_type,
    grantReference: allocation.grant_reference,
  });

  return NextResponse.json({
    success: true,
    deleted: {
      id: allocation.id,
      shares: allocation.shares,
      equityType: allocation.equity_type,
      grantReference: allocation.grant_reference,
    }
  });
}

// PATCH - Update allocation status (admin only)
export async function PATCH(request: Request) {
  const supabase = await createClient();

  // Check if user is authenticated
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Check if user is admin
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { id, status } = body;

  if (!id || !status) {
    return NextResponse.json(
      { error: "id and status are required" },
      { status: 400 }
    );
  }

  if (!["signed", "promised"].includes(status)) {
    return NextResponse.json(
      { error: "status must be 'signed' or 'promised'" },
      { status: 400 }
    );
  }

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id))) {
    return NextResponse.json({ error: "Invalid allocation ID format" }, { status: 400 });
  }

  const adminClient = createAdminClient();

  const { data, error } = await adminClient
    .from("allocations")
    .update({
      status,
      updated_by: `admin:${user.email}`,
      changed_via: "admin-ui",
      change_reason: `Status set to ${status} from admin UI`,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ allocation: data });
}
