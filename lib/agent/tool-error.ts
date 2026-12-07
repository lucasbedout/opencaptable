import { friendlyDbError } from "@/lib/storage-errors";

// The error every agent tool throws. Its own module so tool sets outside tools.ts (knowledge.ts)
// can use it without an import cycle. Re-exported from tools.ts.

export type ToolErrorCode = "invalid_input" | "not_found" | "conflict" | "forbidden" | "unavailable" | "internal";

export class ToolError extends Error {
  constructor(
    message: string,
    public code: ToolErrorCode = "invalid_input",
    public details?: unknown
  ) {
    super(message);
  }
}

/**
 * A failed database query, as a ToolError a model can act on. The raw error (a Postgres message,
 * or the HTML page of an upstream firewall) is logged server-side and never returned.
 */
export function dbFail(error: unknown, what = "query"): ToolError {
  const raw = error && typeof error === "object" && "message" in error ? String((error as { message: unknown }).message) : String(error);
  console.error(`[agent] database ${what} failed:`, raw.slice(0, 500));
  const f = friendlyDbError(error);
  return new ToolError(f.message, f.kind);
}

/** A DocumentError (status code + friendly message) from lib/documents.server.ts as a ToolError. */
export function documentFail(e: { message: string; status: number }): ToolError {
  const code: ToolErrorCode =
    e.status === 404 ? "not_found" : e.status === 409 ? "conflict" : e.status === 503 ? "unavailable" : e.status >= 500 ? "internal" : "invalid_input";
  return new ToolError(e.message, code);
}
