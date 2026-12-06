import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { tenantDb } from "@/lib/tenant-db";

export type AgentScope = "read" | "write";
/** approval: writes become pending changes an admin applies. live: writes apply immediately. */
export type AgentMode = "approval" | "live";

export interface AgentIdentity {
  id: string;
  /** The company this token belongs to. Taken from the token row, never from a request. */
  companyId: string;
  name: string;
  scopes: AgentScope[];
  mode: AgentMode;
  /** Written to updated_by / created_by, and therefore to the audit log. */
  actor: string;
  /** Channel written to changed_via: "mcp:<client>" or "api". Set by the route. */
  via: string;
  /** Last MCP clientInfo.name seen for this token (e.g. "claude-code"). */
  clientName: string | null;
}

/** "Claude Code", "Grok", ... from an MCP clientInfo name. Keeps the audit label short and printable. */
export function cleanClientName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.replace(/[^\p{L}\p{N} ._\-/()]/gu, "").trim().slice(0, 60);
  return name || null;
}

/** Remember which MCP client uses this token, so later stateless calls can say "via MCP (<client>)". */
export async function recordClientName(agent: AgentIdentity, raw: unknown): Promise<AgentIdentity> {
  const name = cleanClientName(raw);
  if (!name || name === agent.clientName) return agent;
  await tenantDb(agent.companyId).from("agent_tokens").update({ client_name: name }).eq("id", agent.id);
  return { ...agent, clientName: name, via: agent.via.startsWith("mcp") ? `mcp:${name}` : agent.via };
}

export const TOKEN_PREFIX = "eqa_";

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

/**
 * Resolve `Authorization: Bearer eqa_...` to an agent identity and its company. The token hash is
 * looked up globally (it is unique); everything after that is scoped to the token's company.
 * Returns null for a missing, malformed, unknown or revoked token.
 */
export async function authenticateAgent(request: Request, channel: "mcp" | "api"): Promise<AgentIdentity | null> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match || !match[1].startsWith(TOKEN_PREFIX) || match[1].length < 40) return null;

  const hash = hashToken(match[1]);
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("agent_tokens")
    .select("id, company_id, name, token_hash, scopes, revoked_at, mode, client_name")
    .eq("token_hash", hash)
    .maybeSingle();

  if (error || !data || data.revoked_at) return null;
  // Defence in depth: constant-time compare of the stored hash.
  const a = Buffer.from(data.token_hash, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  // Supabase query builders are lazy: they only run when awaited. Failure is ignored.
  await tenantDb(data.company_id).from("agent_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);

  const clientName = cleanClientName(data.client_name);
  return {
    id: data.id,
    companyId: data.company_id,
    name: data.name,
    scopes: data.scopes.filter((s): s is AgentScope => s === "read" || s === "write"),
    // Anything but an explicit "live" is approval mode: the safe default.
    mode: data.mode === "live" ? "live" : "approval",
    actor: `agent:${data.name}`,
    via: channel === "mcp" ? `mcp:${clientName ?? "unknown client"}` : "api",
    clientName,
  };
}
