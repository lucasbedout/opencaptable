// Browser side: send an error to /api/errors (best effort, never throws, at most once per error).
const sent = new WeakSet<object>();
export function reportError(error: Error & { digest?: string }) {
  try {
    if (sent.has(error)) return;
    sent.add(error);
    const body = JSON.stringify({ message: error.message || String(error), stack: error.stack, digest: error.digest, path: window.location.pathname });
    if (navigator.sendBeacon?.("/api/errors", new Blob([body], { type: "application/json" }))) return;
    void fetch("/api/errors", { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true }).catch(() => {});
  } catch {
    /* monitoring must never break the page */
  }
}
