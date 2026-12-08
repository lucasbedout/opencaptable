// Hosted MCP server (Streamable HTTP, stateless, JSON responses).
//
// Connect an agent:
//   claude mcp add --transport http equity <NEXT_PUBLIC_APP_URL>/api/mcp \
//     --header "Authorization: Bearer eqa_..."
//
// Implements: initialize, notifications/*, ping, tools/list, tools/call.
// No sessions and no SSE stream: every request is independent and authenticated.

import { NextResponse } from "next/server";
import { authenticateAgent, recordClientName, type AgentIdentity } from "@/lib/agent/auth";
import { appConfig } from "@/lib/app-config";
import { brandFor } from "@/lib/brand.server";
import { companyById } from "@/lib/tenant";
import { TOOLS, ToolError, runTool } from "@/lib/agent/tools";
import { checkAgentRateLimit, rateLimitMessage } from "@/lib/agent/rate-limit";
import { kickWebhooks } from "@/lib/webhooks/kick.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
type Brand = { companyName: string; currency: string };

function serverInfo(brand: Brand) {
  return { name: "equity", title: `${brand.companyName} equity (cap table)`, version: "1.2.0" };
}

function instructions(agent: AgentIdentity, brand: Brand) {
  const { companyName, currency } = brand;
  const { appUrl } = appConfig();
  const writes =
    agent.mode === "approval"
      ? "- This token is in APPROVAL mode: every equity write returns status pending_approval and a change_id. Nothing on the cap table changes until an admin reviews the change and applies it. Pending changes expire after 7 days. Check them with get_change / list_pending_changes."
      : "- This token is in LIVE mode: writes go live immediately on every employee's dashboard.";
  return `${companyName} equity source of truth. Every grant and company fact on ${appUrl} comes from here.
- This token only sees and changes ${companyName}: the company comes from the token, never from tool arguments.
- Start with get_cap_table: it lists holders, grants, company facts and data-quality warnings.
${writes}
- At most 60 requests per minute per token. Over that the server answers HTTP 429 with Retry-After. HTTP 503 with Retry-After means the service is briefly unavailable: retry.
- A new grant states its vesting: vesting_template (standard_4y_1y_cliff is the most common) or cliff_months + vesting_months. Grants with no recorded vesting report "Vesting not recorded" and no vested figure.
- Only write what a signed document (or a documented commitment, status "promised") states. Every write needs a reason and either source_document (where to find the document) or document_id.
- Documents: upload the signed file with attach_document, then pass its document_id to the write so the change points to the real file. In approval mode the upload is a draft too: its document_id works in later drafts right away, and applying them applies the upload first. link_document attaches an existing file. search_documents / get_document read them.
- Holders see the documents linked to their own grants and profile. Never link a document that concerns other people to a holder.
- Never delete: use cancel_grant for duplicates or grants that do not exist; use update_grant to correct a grant.
- Legacy rows (verifiedAt null) were imported by hand and may be wrong; their grant_date holds the vesting start date. Reconcile them against the documents and fix them with update_grant (set both grant_date and vesting_start_date).
- Exercises and lapses: record_exercise (totals per grant). A commitment to exercise, before the proof is on file, is set_pending_exercise; recording the exercise clears it. A holder whose login exists without a profile is repaired by upsert_holder; change_holder_email moves a holder to a new email.
- Background questions (tax rules, benchmarks, guides): search_knowledge, get_rules and get_benchmarks read the public knowledge base on opencaptable.dev. They see no company data. Their results are not legal or tax advice: always pass on the caveats.
- Dates are YYYY-MM-DD (funding round dates may be YYYY-MM, YYYY or null). Money is ${currency}.`;
}

type JsonRpcId = string | number | null;
interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

function rpcResult(id: JsonRpcId, result: unknown) {
  return { jsonrpc: "2.0" as const, id, result };
}
function rpcError(id: JsonRpcId, code: number, message: string, data?: unknown) {
  return { jsonrpc: "2.0" as const, id, error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

async function handle(msg: JsonRpcRequest, agentIn: AgentIdentity, brand: Brand) {
  const id = msg.id ?? null;
  let agent = agentIn;
  switch (msg.method) {
    case "initialize": {
      // Remember the client ("claude-code", "Claude Desktop", ...) so every later, stateless
      // call from this token is recorded as "via MCP (<client>)".
      const clientInfo = msg.params?.clientInfo as { name?: unknown; title?: unknown } | undefined;
      agent = await recordClientName(agent, clientInfo?.title ?? clientInfo?.name);
      const requested = String(msg.params?.protocolVersion ?? "");
      return rpcResult(id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: serverInfo(brand),
        instructions: instructions(agent, brand),
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, {
        tools: TOOLS.filter((t) => agent.scopes.includes(t.scope)).map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: {
            title: t.title,
            readOnlyHint: t.scope === "read",
            destructiveHint: t.destructive === true,
            idempotentHint: t.scope === "read",
            openWorldHint: t.external === true,
          },
        })),
      });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      try {
        const result = await runTool(name, msg.params?.arguments, { agent });
        const structured = result !== null && typeof result === "object" && !Array.isArray(result) ? result : { result };
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          structuredContent: structured,
          isError: false,
        });
      } catch (e) {
        const err = e instanceof ToolError ? e : new ToolError("Internal error", "internal");
        if (!(e instanceof ToolError)) console.error("[mcp] tool crashed:", name, e);
        // Tool failures are results with isError so the model can read and fix them.
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify({ error: err.code, message: err.message, details: err.details }, null, 2) }],
          isError: true,
        });
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}

export async function POST(request: Request) {
  const agent = await authenticateAgent(request, "mcp");
  // Per token when authenticated, per IP otherwise. One HTTP request counts once (a batch holds at most 20).
  const limit = await checkAgentRateLimit(request, "mcp", agent);
  if (!limit.ok && limit.unavailable) {
    // The limiter (database) cannot be reached: a server-side problem, retry later. Not a 429.
    return NextResponse.json(rpcError(null, -32603, rateLimitMessage(limit), { retry_after_seconds: limit.retryAfter }), {
      status: 503,
      headers: { "Retry-After": String(limit.retryAfter) },
    });
  }
  if (!limit.ok) {
    return NextResponse.json(rpcError(null, -32029, rateLimitMessage(limit), { retry_after_seconds: limit.retryAfter }), {
      status: 429,
      headers: { "Retry-After": String(limit.retryAfter) },
    });
  }
  if (!agent) {
    return NextResponse.json(rpcError(null, -32001, "Unauthorized: send Authorization: Bearer <agent token>"), {
      status: 401,
      headers: { "WWW-Authenticate": 'Bearer realm="equity"' },
    });
  }

  // The company comes from the token only. Every tool call below is pinned to it (runTool).
  const company = await companyById(agent.companyId);
  if (!company) return NextResponse.json(rpcError(null, -32001, "Unauthorized"), { status: 401 });
  kickWebhooks(agent.companyId);
  const brand = brandFor({ company });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(rpcError(null, -32700, "Parse error"), { status: 400 });
  }

  const batch = Array.isArray(body);
  const messages = (batch ? body : [body]) as JsonRpcRequest[];
  if (messages.length === 0 || messages.length > 20) {
    return NextResponse.json(rpcError(null, -32600, "Invalid request"), { status: 400 });
  }

  const responses = [];
  for (const msg of messages) {
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      responses.push(rpcError(null, -32600, "Invalid request"));
      continue;
    }
    const isNotification = msg.id === undefined;
    if (isNotification) continue; // notifications/initialized etc.: nothing to answer
    responses.push(await handle(msg, agent, brand));
  }

  if (responses.length === 0) return new Response(null, { status: 202 });
  return NextResponse.json(batch ? responses : responses[0]);
}

// No server-initiated stream and no sessions.
export async function GET() {
  return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
}
export async function DELETE() {
  return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
}
