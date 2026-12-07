import type { Cut } from "./ledger";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ?date=YYYY-MM-DD (default today, UTC) | ?before=<op id> | ?after=<op id> -> a cut, or null if malformed. */
export function cutFrom(params: URLSearchParams, today = new Date().toISOString().slice(0, 10)): Cut | null {
  const before = params.get("before");
  const after = params.get("after");
  const date = params.get("date");
  if (before) return UUID.test(before) ? { before } : null;
  if (after) return UUID.test(after) ? { after } : null;
  if (date) return /^\d{4}-\d{2}-\d{2}$/.test(date) ? { asOf: date } : null;
  return { asOf: today };
}
