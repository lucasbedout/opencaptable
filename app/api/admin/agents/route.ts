// Connected agents (read-only): name, scopes, approval/live mode, last MCP client, last use.
// Token hashes never leave the server. Create / revoke / change mode with bin/agent-token.mjs.
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-guard";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  const { data, error } = await createAdminClient()
    .from("agent_tokens")
    .select("id, name, scopes, mode, client_name, created_at, last_used_at, revoked_at")
    .order("created_at");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ agents: data ?? [] });
}
