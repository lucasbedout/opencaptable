// Register error codes and the version-conflict retry (decisions 1 and 8 of the encryption review).
// Pure.
//
// Database writers raise a code and a generic message, never a quantity, an account number or an
// amount: OC001 the ledger moved since the app validated (retry), OC404 not found, OC409 not in a
// state that allows it, OC400 malformed call, OC403 written outside the writers. Stored errors
// (register_import_batches.last_error) are codes only. Details for the admin who made a request
// come from the app's own validation (lib/register/validate.ts), in the response only.
import type { Issue, IssueCode } from "./validate";

export const VERSION_CONFLICT = "OC001";

export type RegisterErrorCode = IssueCode | "version_conflict" | "not_found" | "state_conflict" | "invalid" | "forbidden" | "duplicate" | "foreign_key" | "internal";

/** HTTP status for a validation issue code. */
export function issueStatus(code: IssueCode): number {
  switch (code) {
    case "negative_balance":
    case "pool_over_granted":
    case "correction_twice":
    case "correction_target_not_posted":
    case "not_pending":
    case "class_retired":
    case "retire_has_credits":
    case "ratio_not_terms":
    case "ratio_mismatch":
    case "exercise_not_underlying":
    case "transfer_unbalanced":
    case "conversion_classes":
    case "nothing_to_split":
    case "backdated_needs_reason":
    case "adjustment_needs_reason":
      return 409;
    case "operation_missing":
    case "correction_target_missing":
      return 404;
    default:
      return 400;
  }
}

/** A database error -> code and status. The database's own message is never passed on. */
export function dbErrorCode(error: { code?: string } | null | undefined): { code: RegisterErrorCode; status: number } {
  switch (error?.code) {
    case VERSION_CONFLICT:
      return { code: "version_conflict", status: 409 };
    case "OC404":
    case "P0002":
      return { code: "not_found", status: 404 };
    case "OC409":
    case "P0001":
    case "23514":
      return { code: "state_conflict", status: 409 };
    case "OC400":
    case "22P02":
    case "22007":
    case "22008":
      return { code: "invalid", status: 400 };
    case "OC403":
      return { code: "forbidden", status: 403 };
    case "23505":
      return { code: "duplicate", status: 409 };
    case "23503":
      return { code: "foreign_key", status: 400 };
    default:
      return { code: "internal", status: 500 };
  }
}

/** Generic, value-free messages for database outcomes. */
export const DB_MESSAGES: Record<string, string> = {
  version_conflict: "the register changed while this was being recorded: try again",
  not_found: "not found in this register",
  state_conflict: "not possible in its current state",
  invalid: "invalid value",
  forbidden: "not allowed",
  duplicate: "already recorded (same source id, code or name, or a second correction)",
  foreign_key: "refers to an account, class, pool or document that is not in this company",
  internal: "the register could not be written",
};

export class RegisterError extends Error {
  constructor(
    message: string,
    public status = 400,
    /** A stable code (lib/register/errors.ts, lib/register/validate.ts). */
    public code: string = status >= 500 ? "internal" : "invalid",
    /** Validation details for the admin who asked (never stored or logged). */
    public issues?: unknown[]
  ) {
    super(message);
  }
}

/** Retries ran out: a retryable 409 for API callers (a RegisterError, so every route maps it). */
export class ConflictRetryExhausted extends RegisterError {
  constructor(public attempts: number) {
    super(DB_MESSAGES.version_conflict, 409, "version_conflict");
  }
}

/** Outcome of one attempt: done, or the ledger moved (re-read, re-validate, retry). */
export type Attempt<T> = { done: T } | { conflict: true };

/**
 * Run `attempt` (read the ledger, validate, write against its version) until it is not a version
 * conflict, at most `max` times (3), with a short random pause between attempts so concurrent
 * writers do not collide again in step.
 */
export async function withVersionRetry<T>(
  attempt: (n: number) => Promise<Attempt<T>>,
  opts: { max?: number; pause?: (n: number) => Promise<void> } = {}
): Promise<T> {
  const max = opts.max ?? 3;
  const pause = opts.pause ?? ((n: number) => new Promise<void>((r) => setTimeout(r, 15 * n + Math.floor(Math.random() * 25))));
  for (let n = 1; n <= max; n++) {
    const r = await attempt(n);
    if ("done" in r) return r.done;
    if (n < max) await pause(n);
  }
  throw new ConflictRetryExhausted(max);
}

/** The worst status among validation issues. */
export function issuesStatus(issues: Issue[]): number {
  const all = issues.map((i) => issueStatus(i.code));
  return all.includes(409) ? 409 : all.includes(404) ? 404 : 400;
}
