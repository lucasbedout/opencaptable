import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getStrikePrice, parseDateOnly } from "@/lib/calculations";
import { getCompanyFacts } from "@/lib/company-facts.server";
import type { DbAllocation, DbAllocationInsert } from "@/lib/database.types";
import { dbToApi } from "@/lib/allocations";

// GET /api/allocations - Get all allocations for the current user
export async function GET() {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await supabase
    .from("allocations")
    .select("*")
    .eq("user_id", user.id)
    .is("cancelled_at", null)
    .order("grant_date", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Cancelled grants are history only; they never reach the dashboard.
  const allocations = (data as DbAllocation[]).map(dbToApi);

  return NextResponse.json({ allocations });
}

// Input validation helpers
function isValidDate(dateString: string): boolean {
  const regex = /^\d{4}-\d{2}-\d{2}$/;
  if (!regex.test(dateString)) return false;
  const date = new Date(dateString);
  return !isNaN(date.getTime());
}

function isValidEquityType(type: string): type is "BSPCE" | "BSA" | "SO" {
  return type === "BSPCE" || type === "BSA" || type === "SO";
}

function isValidStatus(status: string): status is "signed" | "promised" {
  return status === "signed" || status === "promised";
}

function isValidUUID(id: string): boolean {
  const regex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return regex.test(id);
}

// Allocations are admin-issued. Self-service writes are disabled so a user
// cannot forge their own equity (their rows are the same ones the admin
// cap-table reads). This is also enforced at the DB layer by RLS
// (see the RLS policies in 20261205000000_baseline.sql); this app-level gate
// just returns a clean 403 instead of a raw RLS error.
async function requireAdmin(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string
): Promise<boolean> {
  const { data } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userId)
    .single();
  return data?.role === "admin";
}

const ADMIN_ONLY = NextResponse.json(
  { error: "Allocations are managed by an administrator." },
  { status: 403 }
);

// POST /api/allocations - Create a new allocation
export async function POST(request: Request) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!(await requireAdmin(supabase, user.id))) return ADMIN_ONLY;

  try {
    const body = await request.json();
    const { grantDate, shares, equityType, strikePrice, status, grantReference } = body;

    // Validate required fields
    if (!grantDate || shares === undefined || !equityType) {
      return NextResponse.json(
        { error: "Missing required fields: grantDate, shares, equityType" },
        { status: 400 }
      );
    }

    // Validate date format
    if (!isValidDate(grantDate)) {
      return NextResponse.json(
        { error: "Invalid date format. Use YYYY-MM-DD" },
        { status: 400 }
      );
    }

    // Validate shares is a positive integer
    const sharesNum = parseInt(shares, 10);
    if (isNaN(sharesNum) || sharesNum <= 0 || sharesNum > 10000000) {
      return NextResponse.json(
        { error: "Shares must be a positive integer (max 10,000,000)" },
        { status: 400 }
      );
    }

    // Validate equity type
    if (!isValidEquityType(equityType)) {
      return NextResponse.json(
        { error: "Invalid equity type. Must be BSPCE or BSA" },
        { status: 400 }
      );
    }

    // Validate optional strikePrice
    let strikePriceNum: number | undefined;
    if (strikePrice !== undefined) {
      strikePriceNum = parseFloat(strikePrice);
      if (isNaN(strikePriceNum) || strikePriceNum < 0) {
        return NextResponse.json(
          { error: "Strike price must be a non-negative number" },
          { status: 400 }
        );
      }
    }

    // Validate optional status
    if (status !== undefined && !isValidStatus(status)) {
      return NextResponse.json(
        { error: "Invalid status. Must be 'signed' or 'promised'" },
        { status: 400 }
      );
    }

    const insertData: DbAllocationInsert = {
      user_id: user.id,
      grant_date: grantDate,
      shares: sharesNum,
      equity_type: equityType,
      // Derive the strike from the grant date unless explicitly provided.
      strike_price: strikePriceNum ?? getStrikePrice(parseDateOnly(grantDate), (await getCompanyFacts()).strikeTiers).price,
      vesting_start_date: grantDate,
      updated_by: `admin:${user.email}`,
      changed_via: "admin-ui",
      status: status as "signed" | "promised" | undefined,
      grant_reference: grantReference,
    };

    const { data, error } = await supabase
      .from("allocations")
      .insert(insertData)
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const allocation = data as DbAllocation;
    return NextResponse.json({
      allocation: {
        id: allocation.id,
        grantDate: allocation.grant_date,
        shares: allocation.shares,
        equityType: allocation.equity_type,
        strikePrice: allocation.strike_price,
        status: allocation.status,
        grantReference: allocation.grant_reference,
      },
    });
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
}

// PUT /api/allocations - Update an allocation
export async function PUT(request: Request) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!(await requireAdmin(supabase, user.id))) return ADMIN_ONLY;

  try {
    const body = await request.json();
    const { id, grantDate, shares, equityType, strikePrice, status, grantReference } = body;

    // Validate ID
    if (!id || !isValidUUID(id)) {
      return NextResponse.json(
        { error: "Invalid or missing allocation ID" },
        { status: 400 }
      );
    }

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };

    // Validate and add grantDate if provided
    if (grantDate) {
      if (!isValidDate(grantDate)) {
        return NextResponse.json(
          { error: "Invalid date format. Use YYYY-MM-DD" },
          { status: 400 }
        );
      }
      updates.grant_date = grantDate;
    }

    // Validate and add shares if provided
    if (shares !== undefined) {
      const sharesNum = parseInt(shares, 10);
      if (isNaN(sharesNum) || sharesNum <= 0 || sharesNum > 10000000) {
        return NextResponse.json(
          { error: "Shares must be a positive integer (max 10,000,000)" },
          { status: 400 }
        );
      }
      updates.shares = sharesNum;
    }

    // Validate and add equityType if provided
    if (equityType) {
      if (!isValidEquityType(equityType)) {
        return NextResponse.json(
          { error: "Invalid equity type. Must be BSPCE or BSA" },
          { status: 400 }
        );
      }
      updates.equity_type = equityType;
    }

    // Validate and add strikePrice if provided
    if (strikePrice !== undefined) {
      const strikePriceNum = parseFloat(strikePrice);
      if (isNaN(strikePriceNum) || strikePriceNum < 0) {
        return NextResponse.json(
          { error: "Strike price must be a non-negative number" },
          { status: 400 }
        );
      }
      updates.strike_price = strikePriceNum;
    }

    // Validate and add status if provided
    if (status !== undefined) {
      if (!isValidStatus(status)) {
        return NextResponse.json(
          { error: "Invalid status. Must be 'signed' or 'promised'" },
          { status: 400 }
        );
      }
      updates.status = status;
    }

    // Add grantReference if provided (can be null)
    if (grantReference !== undefined) {
      updates.grant_reference = grantReference;
    }

    updates.updated_by = `admin:${user.email}`;
    updates.changed_via = "admin-ui";
    updates.change_reason = "Edited from dashboard";
    updates.updated_at = new Date().toISOString();

    const { data, error } = await supabase
      .from("allocations")
      .update(updates)
      .eq("id", id)
      .eq("user_id", user.id) // Ensure user owns this allocation
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    if (!data) {
      return NextResponse.json({ error: "Allocation not found" }, { status: 404 });
    }

    const allocation = data as DbAllocation;
    return NextResponse.json({
      allocation: {
        id: allocation.id,
        grantDate: allocation.grant_date,
        shares: allocation.shares,
        equityType: allocation.equity_type,
        strikePrice: allocation.strike_price,
        status: allocation.status,
        grantReference: allocation.grant_reference,
      },
    });
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
}

// DELETE /api/allocations - Delete an allocation
export async function DELETE(request: Request) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!(await requireAdmin(supabase, user.id))) return ADMIN_ONLY;

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");

    // Validate ID
    if (!id || !isValidUUID(id)) {
      return NextResponse.json(
        { error: "Invalid or missing allocation ID" },
        { status: 400 }
      );
    }

    // Never hard-delete equity: cancel it (kept in history and the audit log).
    const { error } = await supabase
      .from("allocations")
      .update({
        cancelled_at: new Date().toISOString().slice(0, 10),
        updated_by: `admin:${user.email}`,
      changed_via: "admin-ui",
        change_reason: "Cancelled from dashboard",
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .eq("user_id", user.id); // Ensure user owns this allocation

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
}
