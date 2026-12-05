import { NextResponse } from "next/server";
import { allowedEmailDomains, domainsLabel, hasAllowedDomain } from "@/lib/auth-config";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStrikePrice, parseDateOnly } from "@/lib/calculations";
import { getCompanyFacts } from "@/lib/company-facts.server";
import type { Database } from "@/lib/database.types";

type Profile = Database["public"]["Tables"]["profiles"]["Row"];

// GET - List all members (admin only)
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

  // Fetch all profiles
  const { data: members, error } = await supabase
    .from("profiles")
    .select("*")
    .order("created_at", { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ members: members as Profile[] });
}

// PATCH - Update member role (admin only)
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

  // Parse request body
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { memberId, role } = body;

  if (!memberId || !role) {
    return NextResponse.json(
      { error: "memberId and role are required" },
      { status: 400 }
    );
  }

  if (!["admin", "user"].includes(role)) {
    return NextResponse.json(
      { error: "Invalid role. Must be 'admin' or 'user'" },
      { status: 400 }
    );
  }

  // Prevent admin from demoting themselves
  if (memberId === user.id && role !== "admin") {
    return NextResponse.json(
      { error: "You cannot remove your own admin privileges" },
      { status: 400 }
    );
  }

  // Update member role via the service-role client. The profiles UPDATE RLS
  // policy now forbids changing the role column (anti self-escalation), so an
  // RLS-scoped client cannot toggle another user's role. Admin authorization
  // was already verified above.
  const adminClient = createAdminClient();
  const { data: updatedMember, error } = await adminClient
    .from("profiles")
    .update({
      role,
      updated_by: `admin:${user.email}`,
      changed_via: "admin-ui",
      change_reason: `Role set to ${role} from admin UI`,
      updated_at: new Date().toISOString(),
    })
    .eq("id", memberId)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ member: updatedMember as Profile });
}

// POST - Create new member (auth user + profile + allocation) (admin only)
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

  // Parse request body
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { fullName, email, shares, vestingStartDate, grantReference } = body;

  // Validate required fields
  if (!fullName || !email || !shares || !vestingStartDate) {
    return NextResponse.json(
      { error: "fullName, email, shares, and vestingStartDate are required" },
      { status: 400 }
    );
  }

  // Validate email domain (config: NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS). A bare name gets the first
  // allowed domain. Invite-only deployments (no domains) accept any address.
  const domains = allowedEmailDomains();
  const fullEmail = String(email).includes("@")
    ? String(email).trim().toLowerCase()
    : domains.length
      ? `${String(email).trim().toLowerCase()}@${domains[0]}`
      : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fullEmail)) {
    return NextResponse.json({ error: "Enter a full email address" }, { status: 400 });
  }
  if (domains.length && !hasAllowedDomain(fullEmail)) {
    return NextResponse.json({ error: `Email must be ${domainsLabel()}` }, { status: 400 });
  }

  // Validate shares
  const sharesNum = parseInt(shares, 10);
  if (isNaN(sharesNum) || sharesNum <= 0) {
    return NextResponse.json(
      { error: "Shares must be a positive number" },
      { status: 400 }
    );
  }

  // Use admin client for privileged operations
  const adminClient = createAdminClient();

  // Check for duplicate email in auth
  const { data: existingUsers } = await adminClient.auth.admin.listUsers();
  const duplicate = existingUsers?.users?.find(
    (u) => u.email?.toLowerCase() === fullEmail.toLowerCase()
  );
  if (duplicate) {
    return NextResponse.json(
      { error: `A user with email ${fullEmail} already exists` },
      { status: 409 }
    );
  }

  // 1. Create Supabase auth user (email auto-confirmed, no invite sent)
  const { data: authData, error: authError } =
    await adminClient.auth.admin.createUser({
      email: fullEmail,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });

  if (authError || !authData.user) {
    return NextResponse.json(
      { error: authError?.message || "Failed to create auth user" },
      { status: 500 }
    );
  }

  const newUserId = authData.user.id;

  // 2. Create profile row
  const { error: profileError } = await adminClient.from("profiles").insert({
    id: newUserId,
    email: fullEmail,
    full_name: fullName,
    role: "user",
    updated_by: `admin:${user.email}`,
    changed_via: "admin-ui",
    change_reason: "Added from admin UI",
  });

  if (profileError) {
    // Rollback: delete auth user
    await adminClient.auth.admin.deleteUser(newUserId);
    return NextResponse.json(
      { error: `Failed to create profile: ${profileError.message}` },
      { status: 500 }
    );
  }

  // 3. Create allocation.
  // Strike price is DERIVED from the grant date (409A cutoff) — never hardcoded.
  // grant_reference is a shared tranche name (e.g. "BSA 2026-2"), not a per-user
  // serial, so we take it from the request if provided and otherwise leave it null
  // for an admin to set on the allocation. (The old count-based auto-numbering was
  // race-prone and produced wrong, non-matching references.)
  const facts = await getCompanyFacts();
  const derivedStrike = getStrikePrice(parseDateOnly(String(vestingStartDate)), facts.strikeTiers).price;
  const grantRef =
    typeof grantReference === "string" && grantReference.trim() !== ""
      ? grantReference.trim()
      : null;

  const { error: allocError } = await adminClient.from("allocations").insert({
    user_id: newUserId,
    grant_date: vestingStartDate,
    vesting_start_date: vestingStartDate,
    shares: sharesNum,
    equity_type: "BSA",
    strike_price: derivedStrike,
    status: "signed",
    grant_reference: grantRef,
    updated_by: `admin:${user.email}`,
      changed_via: "admin-ui",
    change_reason: "Added with new member from admin UI",
  });

  if (allocError) {
    // Profile is created but allocation failed - log but don't rollback user
    console.error(
      `[WARN] Allocation creation failed for ${fullEmail}: ${allocError.message}`
    );
    return NextResponse.json(
      {
        error: `User created but allocation failed: ${allocError.message}. You can add the allocation manually.`,
        partialSuccess: true,
        userId: newUserId,
      },
      { status: 207 }
    );
  }

  console.log(`[AUDIT] New member created by admin ${user.email}:`, {
    createdAt: new Date().toISOString(),
    adminId: user.id,
    adminEmail: user.email,
    newUserId,
    newUserEmail: fullEmail,
    fullName,
    shares: sharesNum,
    grantRef,
  });

  return NextResponse.json({
    success: true,
    member: {
      id: newUserId,
      email: fullEmail,
      fullName,
      shares: sharesNum,
      grantReference: grantRef,
    },
  });
}

// DELETE - Delete member (auth user + profile + allocations) (admin only)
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
  const memberId = searchParams.get("id");

  if (!memberId) {
    return NextResponse.json({ error: "Member ID required" }, { status: 400 });
  }

  // Validate UUID format
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(memberId)) {
    return NextResponse.json({ error: "Invalid member ID format" }, { status: 400 });
  }

  // Prevent deleting yourself
  if (memberId === user.id) {
    return NextResponse.json(
      { error: "You cannot delete your own account" },
      { status: 400 }
    );
  }

  const adminClient = createAdminClient();

  // Get member info for audit log
  const { data: targetProfile } = await adminClient
    .from("profiles")
    .select("id, email, full_name")
    .eq("id", memberId)
    .single();

  if (!targetProfile) {
    return NextResponse.json({ error: "Member not found" }, { status: 404 });
  }

  // Equity is never hard-deleted. A member with any grant (even cancelled) keeps their
  // profile; record a departure with set_termination / cancel grants instead.
  const { count: grantCount, error: allocError } = await adminClient
    .from("allocations")
    .select("id", { count: "exact", head: true })
    .eq("user_id", memberId);

  if (allocError) {
    return NextResponse.json({ error: allocError.message }, { status: 500 });
  }
  if ((grantCount ?? 0) > 0) {
    return NextResponse.json(
      {
        error:
          "This member has equity history and cannot be deleted. Set a termination date or cancel their grants instead.",
      },
      { status: 409 }
    );
  }

  // 2. Delete profile
  const { error: profileError } = await adminClient
    .from("profiles")
    .delete()
    .eq("id", memberId);

  if (profileError) {
    return NextResponse.json(
      { error: `Failed to delete profile: ${profileError.message}` },
      { status: 500 }
    );
  }

  // 3. Delete auth user
  const { error: authError } = await adminClient.auth.admin.deleteUser(memberId);

  if (authError) {
    console.error(`[WARN] Auth user deletion failed for ${memberId}: ${authError.message}`);
    // Profile + allocations already deleted, log but don't fail
  }

  console.log(`[AUDIT] Member deleted by admin ${user.email}:`, {
    deletedAt: new Date().toISOString(),
    adminId: user.id,
    adminEmail: user.email,
    deletedUserId: memberId,
    deletedUserEmail: targetProfile.email,
    deletedUserName: targetProfile.full_name,
  });

  return NextResponse.json({ success: true });
}
