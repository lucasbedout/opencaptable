// Shareholder register set-up (admin only, MFA when the company requires it).
//   GET  /api/admin/register/setup -> { accounts, classes, pools, authorizations }
//   POST { action: "create_account", account }            -> { account }   (never invites anyone)
//   POST { action: "update_account", id, patch }          -> { account }
//   POST { action: "archive_account" | "unarchive_account", id }
//   POST { action: "create_class", securityClass }        -> { securityClass }
//   POST { action: "update_class", id, patch }            -> { securityClass }  (name, characteristics, retired_on, expires_on)
//   POST { action: "create_pool", pool }                  -> { pool }
//   POST { action: "authorize_pool", authorization }      -> { authorization }
// Admin actions apply directly (admins are the approvers) and are audited by DB triggers.
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import {
  RegisterError,
  addAuthorization,
  createAccount,
  createClass,
  createPool,
  listSetup,
  setAccountArchived,
  updateAccount,
  updateClass,
} from "@/lib/register/setup.server";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  try {
    return NextResponse.json(await listSetup(auth.ctx.db));
  } catch (e) {
    if (e instanceof RegisterError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`admin-register:${auth.ctx.companyId}`, 600, 3600);
  if (limited) return limited;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const db = auth.ctx.db;
  const a = { actor: auth.actor, via: "admin-ui", reason: typeof body.reason === "string" ? body.reason.slice(0, 500) : null };
  const id = typeof body.id === "string" && UUID_RE.test(body.id) ? body.id : null;
  try {
    switch (body.action) {
      case "create_account":
        return NextResponse.json({ account: await createAccount(db, body.account, a) });
      case "update_account":
        if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
        return NextResponse.json({ account: await updateAccount(db, id, body.patch, a) });
      case "archive_account":
      case "unarchive_account":
        if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
        return NextResponse.json({ account: await setAccountArchived(db, id, body.action === "archive_account", a) });
      case "create_class":
        return NextResponse.json({ securityClass: await createClass(db, body.securityClass, a, auth.ctx.company.currency) });
      case "update_class":
        if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
        return NextResponse.json({ securityClass: await updateClass(db, id, body.patch, a) });
      case "create_pool":
        return NextResponse.json({ pool: await createPool(db, body.pool, a) });
      case "authorize_pool":
        return NextResponse.json({ authorization: await addAuthorization(db, body.authorization, a) });
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    if (e instanceof RegisterError) return NextResponse.json({ error: e.message }, { status: e.status });
    // No body or row data in logs: only the action and the error class.
    console.error("[admin register setup]", String(body.action), e instanceof Error ? e.name : "error");
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
