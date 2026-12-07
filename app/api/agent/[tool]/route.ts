// REST mirror of the MCP tools, for agents that speak plain HTTP.
//   GET  /api/agent/tools                  -> tool catalogue (scoped to the token)
//   POST /api/agent/<tool_name>  {args}    -> run a tool
import { NextResponse } from "next/server";
import { authenticateAgent } from "@/lib/agent/auth";
import { TOOLS, ToolError, runTool } from "@/lib/agent/tools";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const STATUS: Record<ToolError["code"], number> = {
  invalid_input: 400,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  unavailable: 503,
  internal: 500,
};

export async function GET(request: Request, { params }: { params: Promise<{ tool: string }> }) {
  const agent = await authenticateAgent(request, "api");
  if (!agent) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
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
  const agent = await authenticateAgent(request, "api");
  if (!agent) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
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
      return NextResponse.json({ error: e.code, message: e.message, details: e.details }, { status: STATUS[e.code] });
    }
    console.error("[agent api] tool crashed:", tool, e);
    return NextResponse.json({ error: "internal", message: "Internal error" }, { status: 500 });
  }
}
