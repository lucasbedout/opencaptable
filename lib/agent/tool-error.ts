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
