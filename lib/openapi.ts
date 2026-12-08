// OpenAPI 3.1 description of the public HTTP surface, generated from the agent tool definitions
// (lib/agent/tools.ts TOOLS) so it can never drift from what the server accepts. Pure: the route
// app/api/openapi.json passes the tools and the URLs in.
//
// What it covers:
//   - the REST mirror of the agent tools: GET /api/agent/tools, and one POST /api/agent/<tool>
//     per tool with the tool's inputSchema as the request body (bearer eqa_ token);
//   - the admin CSV exports (session cookie);
//   - /api/health and this document;
//   - the public knowledge base the knowledge tools read (external server <KB_URL>/api/kb).
// Status codes and error bodies mirror app/api/agent/[tool]/route.ts and lib/agent/tool-error.ts.
import type { ToolErrorCode } from "@/lib/agent/tool-error";

export interface OpenApiTool {
  name: string;
  title: string;
  description: string;
  scope: "read" | "write";
  destructive?: boolean;
  external?: boolean;
  inputSchema: Record<string, unknown>;
}

export interface OpenApiOptions {
  /** Origin of this app, e.g. https://app.opencaptable.dev. */
  serverUrl: string;
  /** Knowledge base origin (KB_URL), e.g. https://opencaptable.dev. */
  kbUrl: string;
  /** API version string. */
  version?: string;
}

type Json = Record<string, unknown>;

/** Tool error code -> HTTP status on the REST mirror. Same table as app/api/agent/[tool]/route.ts. */
export const TOOL_ERROR_STATUS: Record<ToolErrorCode, number> = {
  invalid_input: 400,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  unavailable: 503,
  internal: 500,
};

const ref = (name: string) => ({ $ref: `#/components/responses/${name}` });
const schemaRef = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const RETRY_AFTER = {
  description: "Seconds to wait before retrying.",
  schema: { type: "integer", minimum: 1 },
};

function errorResponse(description: string, codes: string[], extra: Json = {}): Json {
  return {
    description,
    content: {
      "application/json": {
        schema: { allOf: [schemaRef("Error"), { properties: { error: { enum: codes } } }] },
      },
    },
    ...extra,
  };
}

function components(): Json {
  return {
    securitySchemes: {
      agentToken: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "eqa_ agent token",
        description:
          "An agent token created by a company owner (/admin > Company > Connected agents, or bin/agent-token.mjs). " +
          "Header: `Authorization: Bearer eqa_...`. The token belongs to one company: every call reads and writes that company only. " +
          "Scopes: `read` (read tools) and `write` (write tools). Write tools on a token in approval mode (the default) return a draft an admin applies.",
      },
      sessionCookie: {
        type: "apiKey",
        in: "cookie",
        name: "sb-auth-token",
        description:
          "The Supabase session cookies set by signing in to the app (the exact name is sb-<project-ref>-auth-token). Owner or admin of the active company, with a verified authenticator when the company requires MFA.",
      },
    },
    schemas: {
      Error: {
        type: "object",
        required: ["error"],
        properties: {
          error: { type: "string", description: "Machine-readable code." },
          message: { type: "string", description: "What went wrong, for a person or a model to act on. Never a raw database error." },
          details: { description: "Optional structured details." },
        },
      },
      RateLimited: {
        type: "object",
        required: ["error", "message", "retry_after_seconds"],
        properties: {
          error: { const: "rate_limited" },
          message: { type: "string" },
          retry_after_seconds: { type: "integer", minimum: 1 },
        },
      },
      PendingApproval: {
        type: "object",
        description: "What a write tool returns in approval mode: a draft waiting for an admin.",
        required: ["status", "change_id"],
        properties: {
          status: { const: "pending_approval" },
          change_id: { type: "string", format: "uuid" },
          summary: { type: "string" },
          expires_at: { type: "string", format: "date-time" },
        },
      },
      ToolSummary: {
        type: "object",
        required: ["name", "description", "scope", "inputSchema"],
        properties: {
          name: { type: "string" },
          description: { type: "string" },
          scope: { enum: ["read", "write"] },
          inputSchema: { type: "object", description: "JSON Schema of the arguments." },
        },
      },
      Health: {
        type: "object",
        required: ["ok", "db"],
        properties: {
          ok: { type: "boolean" },
          db: { enum: ["ok", "down"] },
          ms: { type: "integer" },
          release: { type: ["string", "null"], description: "Short commit SHA of the deployment." },
        },
      },
      KbResult: {
        type: "object",
        properties: {
          table: { type: "string" },
          count: { type: "integer" },
          caveats: { type: "array", items: { type: "string" } },
          items: { type: "array", items: { type: "object" } },
        },
      },
    },
    responses: {
      BadRequest: errorResponse("Invalid arguments (`invalid_input`): unknown argument, wrong type, failed validation, or a body that is not JSON.", ["invalid_input"]),
      Unauthorized: {
        description: "Missing, malformed, unknown or revoked token.",
        content: { "application/json": { schema: { type: "object", properties: { error: { const: "unauthorized" } } } } },
      },
      Forbidden: errorResponse("The token lacks the scope this tool needs (`forbidden`).", ["forbidden"]),
      NotFound: errorResponse("Unknown tool, or an id that does not exist in the token's company (`not_found`). Another company's ids also answer 404.", ["not_found"]),
      Conflict: errorResponse("The change conflicts with the current data, e.g. a duplicate (`conflict`).", ["conflict"]),
      RateLimited: {
        description: "More than 60 requests a minute on this token (20 per IP without a valid token).",
        headers: { "Retry-After": RETRY_AFTER },
        content: { "application/json": { schema: schemaRef("RateLimited") } },
      },
      Unavailable: errorResponse("The database, storage or knowledge base did not answer (`unavailable`). Retry later.", ["unavailable"], {
        headers: { "Retry-After": RETRY_AFTER },
      }),
      Internal: errorResponse("Unexpected server error (`internal`). Logged on the server.", ["internal"]),
    },
  };
}

/** Shared responses of every agent call. */
function agentErrors(): Json {
  return {
    "400": ref("BadRequest"),
    "401": ref("Unauthorized"),
    "403": ref("Forbidden"),
    "404": ref("NotFound"),
    "409": ref("Conflict"),
    "429": ref("RateLimited"),
    "500": ref("Internal"),
    "503": ref("Unavailable"),
  };
}

function hasRequired(schema: Json): boolean {
  return Array.isArray(schema.required) && schema.required.length > 0;
}

function toolOperation(tool: OpenApiTool): Json {
  const kind = tool.external ? "Knowledge base" : tool.scope === "write" ? "Write tools" : "Read tools";
  const scopeNote =
    tool.scope === "write"
      ? "Requires a token with the `write` scope. In approval mode (default) the result is a `pending_approval` draft an admin applies in /admin > Drafted changes."
      : "Requires a token with the `read` scope.";
  const resultSchema =
    tool.scope === "write"
      ? { anyOf: [schemaRef("PendingApproval"), { description: "The applied change (live mode)." }] }
      : { description: "The tool's answer." };
  return {
    operationId: tool.name,
    summary: tool.title,
    description: `${tool.description}\n\n${scopeNote}`,
    tags: [kind],
    "x-scope": tool.scope,
    ...(tool.destructive ? { "x-destructive": true } : {}),
    security: [{ agentToken: [] }],
    requestBody: {
      required: hasRequired(tool.inputSchema),
      description: "The tool's arguments as a JSON object. Unknown arguments are refused. An empty body means no arguments.",
      content: { "application/json": { schema: tool.inputSchema } },
    },
    responses: {
      "200": {
        description: "The tool ran.",
        content: {
          "application/json": {
            schema: { type: "object", required: ["result"], properties: { result: resultSchema } },
          },
        },
      },
      ...agentErrors(),
    },
  };
}

function csvExport(kind: "cap-table" | "holders"): Json {
  const what =
    kind === "cap-table"
      ? "One row per active grant: holder name, email, type, grant reference, shares, grant date, vesting start, cliff months, vesting months, yearly %, strike price, subscription price (BSA), vested today, exercised, forfeited or lapsed, remaining, status, departure date."
      : "One row per member: name, email, role, active grants, granted, vested today, exercised, forfeited or lapsed, remaining, departure date and status.";
  return {
    get: {
      operationId: kind === "cap-table" ? "export_cap_table_csv" : "export_holders_csv",
      summary: kind === "cap-table" ? "Download the cap table (CSV)" : "Download the holders summary (CSV)",
      description: `${what} UTF-8 with BOM, comma separated, RFC 4180 quoting, formula-safe text cells. Owner or admin of the active company. Every download is recorded in the audit log; if the record cannot be written, nothing is returned (503). Agents use the export_cap_table tool instead.`,
      tags: ["Exports"],
      security: [{ sessionCookie: [] }],
      responses: {
        "200": {
          description: `The CSV file, named <short-name>-${kind}-YYYY-MM-DD.csv in Content-Disposition.`,
          headers: { "Content-Disposition": { schema: { type: "string" } } },
          content: { "text/csv": { schema: { type: "string" } } },
        },
        "401": { description: "Not signed in.", content: { "application/json": { schema: schemaRef("Error") } } },
        "403": { description: "Not an owner or admin of the active company, or MFA not verified (`mfa_required`).", content: { "application/json": { schema: schemaRef("Error") } } },
        "429": { description: "Too many exports a minute.", content: { "application/json": { schema: schemaRef("Error") } } },
        "503": ref("Unavailable"),
      },
    },
  };
}

function kbPath(table: "resources" | "rules" | "benchmarks", kbServer: string): Json {
  const params: Record<typeof table, Json[]> = {
    resources: [
      { name: "q", in: "query", required: true, schema: { type: "string" } },
      { name: "geo", in: "query", schema: { enum: ["US", "France", "Europe", "Global"] } },
      { name: "audience", in: "query", schema: { enum: ["employee", "founder", "both"] } },
      { name: "format", in: "query", schema: { type: "string" } },
      { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 50 } },
    ],
    rules: [
      { name: "geo", in: "query", required: true, schema: { enum: ["US", "France"] } },
      { name: "topic", in: "query", schema: { type: "string" } },
    ],
    benchmarks: [
      { name: "q", in: "query", schema: { type: "string" }, description: "Part of the metric name." },
      { name: "geo", in: "query", schema: { type: "string" } },
    ],
  };
  return {
    servers: [{ url: kbServer, description: "Public knowledge base (no company data, no auth)" }],
    get: {
      operationId: `kb_${table}`,
      summary: `Knowledge base: ${table}`,
      description: "Public, read-only. Not legal or tax advice: pass the caveats on. The knowledge base tools of the agent API call this.",
      tags: ["Knowledge base"],
      security: [],
      parameters: params[table],
      responses: {
        "200": { description: "Matching items with caveats.", content: { "application/json": { schema: schemaRef("KbResult") } } },
      },
    },
  };
}

/** The whole OpenAPI 3.1 document. */
export function buildOpenApi(tools: readonly OpenApiTool[], opts: OpenApiOptions): Json {
  const serverUrl = opts.serverUrl.replace(/\/+$/, "");
  const kbServer = `${opts.kbUrl.replace(/\/+$/, "")}/api/kb`;
  const paths: Json = {
    "/api/agent/tools": {
      get: {
        operationId: "list_tools",
        summary: "List the tools this token may call",
        description: "The tool catalogue filtered by the token's scopes.",
        tags: ["Agent API"],
        security: [{ agentToken: [] }],
        responses: {
          "200": {
            description: "The tools.",
            content: {
              "application/json": {
                schema: { type: "object", required: ["tools"], properties: { tools: { type: "array", items: schemaRef("ToolSummary") } } },
              },
            },
          },
          "401": ref("Unauthorized"),
          "429": ref("RateLimited"),
        },
      },
    },
  };
  for (const tool of tools) paths[`/api/agent/${tool.name}`] = { post: toolOperation(tool) };
  paths["/api/admin/export/cap-table.csv"] = csvExport("cap-table");
  paths["/api/admin/export/holders.csv"] = csvExport("holders");
  paths["/api/health"] = {
    get: {
      operationId: "health",
      summary: "Health check",
      description: "200 when the app and the database answer, 503 otherwise. Returns no company data.",
      tags: ["Service"],
      security: [],
      responses: {
        "200": { description: "Up.", content: { "application/json": { schema: schemaRef("Health") } } },
        "503": { description: "The database does not answer.", content: { "application/json": { schema: schemaRef("Health") } } },
      },
    },
  };
  paths["/api/openapi.json"] = {
    get: {
      operationId: "openapi",
      summary: "This document",
      tags: ["Service"],
      security: [],
      responses: { "200": { description: "OpenAPI 3.1 document.", content: { "application/json": { schema: { type: "object" } } } } },
    },
  };
  for (const table of ["resources", "rules", "benchmarks"] as const) paths[`/kb/${table}`] = kbPath(table, kbServer);

  return {
    openapi: "3.1.0",
    jsonSchemaDialect: "https://spec.openapis.org/oas/3.1/dialect/base",
    info: {
      title: "Open Cap Table API",
      version: opts.version ?? "1.0.0",
      summary: "Agent tools over REST, cap table exports, health.",
      description:
        "Every agent tool is also an MCP tool on /api/mcp (same names, same arguments). " +
        "Authenticate with `Authorization: Bearer eqa_...`. A token belongs to one company and only ever sees that company. " +
        "Errors are JSON `{error, message}`: 400 invalid_input, 401 unauthorized, 403 forbidden, 404 not_found, 409 conflict, 429 rate_limited (with Retry-After), 500 internal, 503 unavailable (with Retry-After). " +
        "Rate limit: 60 requests a minute per token. " +
        "The /kb/* paths are on the public knowledge base server (" + kbServer + "), not on this app.",
      license: { name: "MIT", identifier: "MIT" },
    },
    externalDocs: { description: "Agents and MCP guide", url: "https://github.com/themobilefirstco/opencaptable/blob/main/docs/agents-mcp.md" },
    servers: [{ url: serverUrl, description: "This Open Cap Table app" }],
    security: [{ agentToken: [] }],
    tags: [
      { name: "Agent API", description: "Tool catalogue." },
      { name: "Read tools", description: "Need the read scope." },
      { name: "Write tools", description: "Need the write scope. Drafts in approval mode." },
      { name: "Knowledge base", description: "Public equity knowledge base (no company data)." },
      { name: "Exports", description: "CSV downloads for admins." },
      { name: "Service", description: "Health and this document." },
    ],
    paths,
    components: components(),
  };
}
