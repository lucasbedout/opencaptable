// Browser side: send an error to /api/errors (best effort, never throws, at most once per error).
// `context` says where it happened ("mfa enroll", "onboarding import"); it prefixes the message.
const sent = new WeakSet<object>();
export function reportError(error: Error & { digest?: string }, context?: string) {
  try {
    if (sent.has(error)) return;
    sent.add(error);
    const message = error.message || String(error);
    const body = JSON.stringify({ message: context ? `[${context}] ${message}` : message, stack: error.stack, digest: error.digest, path: window.location.pathname });
    if (navigator.sendBeacon?.("/api/errors", new Blob([body], { type: "application/json" }))) return;
    void fetch("/api/errors", { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true }).catch(() => {});
  } catch {
    /* monitoring must never break the page */
  }
}
