// The pure rules of webhook delivery: signature and retry schedule. No I/O. See docs/webhooks.md.
import { createHmac, timingSafeEqual } from "node:crypto";
export * from "./catalog";

export const SIGNATURE_HEADER = "OpenCaptable-Signature";
export const EVENT_HEADER = "OpenCaptable-Event";
export const DELIVERY_HEADER = "OpenCaptable-Delivery";
export const SECRET_PREFIX = "whsec_";

/** Retry delays after attempt 1, 2, 3, 4, 5 fail. The 6th failure is final. */
export const RETRY_DELAYS_SECONDS = [60, 5 * 60, 30 * 60, 2 * 3600, 12 * 3600] as const;
export const MAX_ATTEMPTS = RETRY_DELAYS_SECONDS.length + 1;
/** An endpoint is disabled after this many failed attempts in a row. */
export const DISABLE_AFTER_FAILURES = 20;
export const DELIVERY_TIMEOUT_MS = 10_000;

/**
 * After `attempts` failed attempts (1-based count, this one included): when to try again, or null
 * when the delivery has failed for good.
 */
export function nextAttemptAt(attempts: number, now: Date = new Date()): Date | null {
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error("attempts must be a positive integer");
  if (attempts >= MAX_ATTEMPTS) return null;
  return new Date(now.getTime() + RETRY_DELAYS_SECONDS[attempts - 1] * 1000);
}

/** hex(HMAC-SHA256(secret, `${timestamp}.${body}`)). The key is the whole secret string, prefix included. */
export function computeSignature(secret: string, timestamp: number, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
}

/** The OpenCaptable-Signature header value: `t=<unix seconds>,v1=<hex>`. */
export function signatureHeader(secret: string, timestamp: number, body: string): string {
  return `t=${timestamp},v1=${computeSignature(secret, timestamp, body)}`;
}

/**
 * Receiver side (also used by tests and documented in docs/webhooks.md): true when the header
 * matches the body and the timestamp is within `toleranceSeconds` of now.
 */
export function verifySignature(
  secret: string,
  header: string,
  body: string,
  opts: { toleranceSeconds?: number; now?: number } = {}
): boolean {
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    })
  );
  const t = Number(parts.t);
  if (!Number.isInteger(t) || typeof parts.v1 !== "string" || !/^[0-9a-f]{64}$/.test(parts.v1)) return false;
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (opts.toleranceSeconds ?? 300)) return false;
  const expected = Buffer.from(computeSignature(secret, t, body), "hex");
  return timingSafeEqual(expected, Buffer.from(parts.v1, "hex"));
}
