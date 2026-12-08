// A database error in a route: logged raw on the server, answered with a readable message
// (lib/storage-errors.ts friendlyDbError). Never returns the raw Postgres / PostgREST text.
import { NextResponse } from "next/server";
import { friendlyDbError, type FriendlyErrorKind } from "@/lib/storage-errors";

export const STATUS_FOR_KIND: Record<FriendlyErrorKind, number> = {
  invalid_input: 400,
  not_found: 404,
  conflict: 409,
  unavailable: 503,
  internal: 500,
};

/** Log the raw error under `scope`, return { error: <friendly message> } with a matching status. */
export function dbErrorResponse(scope: string, error: unknown): NextResponse {
  const e = (error && typeof error === "object" ? error : {}) as { message?: unknown; code?: unknown };
  console.error(`[${scope}] database error:`, typeof e.code === "string" ? e.code : "", typeof e.message === "string" ? e.message : error);
  const f = friendlyDbError(error);
  return NextResponse.json({ error: f.message }, { status: STATUS_FOR_KIND[f.kind] });
}
