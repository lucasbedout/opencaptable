// REST mirror of the MCP tools, for agents that speak plain HTTP.
//   GET  /api/agent/tools                  -> tool catalogue (scoped to the token)
//   POST /api/agent/<tool_name>  {args}    -> run a tool
import { NextResponse } from "next/server";
import { authenticateAgent } from "@/lib/agent/auth";
import { TOOLS, ToolError, runTool } from "@/lib/agent/tools";
import { checkAgentRateLimit, rateLimitMessage } from "@/lib/agent/rate-limit";
import { TOOL_ERROR_STATUS } from "@/lib/openapi";
import { kickWebhooks } from "@/lib/webhooks/kick.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Tool error code -> HTTP status. One table, shared with the OpenAPI document.
const STATUS = TOOL_ERROR_STATUS;

const UNAVAILABLE_RETRY_SECONDS = 30;

/** Authenticate and count the request. Returns the agent, or the 401 / 429 / 503 response. */
async function gate(request: Request) {
  const agent = await authenticateAgent(request, "api");
  const limit = await checkAgentRateLimit(request, "api", agent);
  if (!limit.ok && limit.unavailable)
    return {
      response: NextResponse.json(
        { error: "unavailable", message: rateLimitMessage(limit), retry_after_seconds: limit.retryAfter },
        { status: 503, headers: { "Retry-After": String(limit.retryAfter) } }
      ),
    };
  if (!limit.ok)
    return {
      response: NextResponse.json(
        { error: "rate_limited", message: rateLimitMessage(limit), retry_after_seconds: limit.retryAfter },
        { status: 429, headers: { "Retry-After": String(limit.retryAfter) } }
      ),
    };
  if (!agent) return { response: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  return { agent };
}

export async function GET(request: Request, { params }: { params: Promise<{ tool: string }> }) {
  const g = await gate(request);
  if ("response" in g) return g.response;
  const { agent } = g;
  const { tool } = await params;
  if (tool !== "tools") return NextResponse.json({ error: "use POST to run a tool" }, { status: 405 });
  return NextResponse.json({
    tools: TOOLS.filter((t) => agent.scopes.includes(t.scope)).map(({ name, description, scope, inputSchema }) => ({
      name,
      description,
      scope,
      inputSchema,
    })),
  });
}

export async function POST(request: Request, { params }: { params: Promise<{ tool: string }> }) {
  const g = await gate(request);
  if ("response" in g) return g.response;
  const { agent } = g;
  kickWebhooks(agent.companyId);
  const { tool } = await params;

  let args: unknown = {};
  const text = await request.text();
  if (text.trim()) {
    try {
      args = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: "invalid_input", message: "Body must be JSON" }, { status: 400 });
    }
  }

  try {
    return NextResponse.json({ result: await runTool(tool, args, { agent }) });
  } catch (e) {
    if (e instanceof ToolError) {
      // A 503 tells the client when to try again (documented in /api/openapi.json).
      const headers = e.code === "unavailable" ? { "Retry-After": String(UNAVAILABLE_RETRY_SECONDS) } : undefined;
      return NextResponse.json({ error: e.code, message: e.message, details: e.details }, { status: STATUS[e.code], headers });
    }
    console.error("[agent api] tool crashed:", tool, e);
    return NextResponse.json({ error: "internal", message: "Internal error" }, { status: 500 });
  }
}
