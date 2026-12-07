// Agent tokens of the active company.
//   GET  -> name, scopes, approval/live mode, last MCP client, last use (admins). Hashes never leave the server.
//   POST { action: "create", name, scopes }        -> token shown ONCE (owner only)
//   POST { action: "revoke", id }                  -> (owner only)
//   POST { action: "mode", id, mode }              -> approval | live (owner only)
// A token belongs to the company it was created in; /api/mcp resolves the company from it.
import { NextResponse } from "next/server";
import { limitOr429, requireAdmin, UUID_RE } from "@/lib/admin-guard";
import { generateToken, hashToken } from "@/lib/agent/auth";
import { auditTokenEvent } from "@/lib/agent/token-audit";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const { data, error } = await auth.ctx.db
    .from("agent_tokens")
    .select("id, name, scopes, mode, client_name, created_at, created_by, last_used_at, revoked_at")
    .order("created_at");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ agents: data ?? [], canManage: auth.ctx.role === "owner" });
}

export async function POST(request: Request) {
  const auth = await requireAdmin({ owner: true });
  if ("response" in auth) return auth.response;
  const limited = await limitOr429(`agents:${auth.ctx.companyId}`, 30, 3600);
  if (limited) return limited;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const db = auth.ctx.db;

  if (body.action === "create") {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(name))
      return NextResponse.json({ error: "Name: lowercase letters, digits and dashes (e.g. legal-agent)." }, { status: 400 });
    const requested = Array.isArray(body.scopes) ? body.scopes : ["read"];
    if (!requested.every((s) => s === "read" || s === "write"))
      return NextResponse.json({ error: "Scopes: read, write" }, { status: 400 });
    const scopes = [...new Set(["read", ...(requested as string[])])];
    const token = generateToken();
    const { data: created, error } = await db
      .from("agent_tokens")
      .insert({ name, token_hash: hashToken(token), scopes, mode: "approval", created_by: auth.actor })
      .select("id")
      .single();
    if (error)
      return NextResponse.json(
        { error: error.code === "23505" ? "A token with this name already exists." : error.message },
        { status: error.code === "23505" ? 409 : 500 }
      );
    await auditTokenEvent(db, { kind: "created", tokenId: created.id, name, scopes, mode: "approval" }, auth.actor);
    return NextResponse.json({ token, name, scopes, mode: "approval" });
  }

  const id = typeof body.id === "string" && UUID_RE.test(body.id) ? body.id : null;
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });

  if (body.action === "revoke") {
    const { data, error } = await db
      .from("agent_tokens")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", id)
      .is("revoked_at", null)
      .select("id, name");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data?.length) return NextResponse.json({ error: "Not found" }, { status: 404 });
    await auditTokenEvent(db, { kind: "revoked", tokenId: id, name: data[0].name }, auth.actor);
    return NextResponse.json({ ok: true });
  }
  if (body.action === "mode") {
    if (body.mode !== "approval" && body.mode !== "live") return NextResponse.json({ error: "mode: approval or live" }, { status: 400 });
    const { data: prev } = await db.from("agent_tokens").select("mode").eq("id", id).maybeSingle();
    const { data, error } = await db.from("agent_tokens").update({ mode: body.mode }).eq("id", id).select("id, name");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data?.length) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (prev?.mode !== body.mode)
      await auditTokenEvent(db, { kind: "mode", tokenId: id, name: data[0].name, from: prev?.mode ?? null, to: body.mode }, auth.actor);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
