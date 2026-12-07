// Pure helpers for error monitoring (no I/O): scrub, fingerprint, input limits. Tested.

const MAX = { message: 500, stack: 4000, path: 300, digest: 100, ua: 300 } as const;

/** Remove anything that could identify a person or unlock an account before an error is stored or sent. */
export function scrub(text: string): string {
  return text
    .replace(/eqa_[A-Za-z0-9_-]+/g, "eqa_[redacted]")
    .replace(/\b(sk|pk|vck|re)_[A-Za-z0-9_-]{8,}/g, "[key]")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[jwt]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/([?&](?:token_hash|token|code|sig|key|access_token|refresh_token)=)[^&\s"']+/gi, "$1[redacted]");
}

/** Same bug, same fingerprint: ids and numbers do not split one bug into many. */
export function fingerprint(source: string, message: string, path: string | null | undefined): string {
  const norm = (s: string) =>
    s
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")
      .replace(/\d+/g, "#")
      .slice(0, 200);
  const route = (path ?? "").split("?")[0];
  let h = 2166136261;
  for (const ch of `${source}|${norm(message)}|${norm(route)}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h.toString(16).padStart(8, "0");
}

export type ErrorInput = {
  source: "server" | "client";
  message: string;
  path?: string | null;
  digest?: string | null;
  routeType?: string | null;
  stack?: string | null;
  userAgent?: string | null;
};

const cut = (v: unknown, n: number) => (typeof v === "string" && v ? scrub(v).slice(0, n) : null);

/** Normalise and limit what a client may send. Returns null for junk. */
export function cleanErrorInput(raw: unknown, source: "server" | "client"): ErrorInput | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const message = cut(r.message, MAX.message);
  if (!message) return null;
  return {
    source,
    message,
    path: cut(r.path, MAX.path),
    digest: cut(r.digest, MAX.digest),
    routeType: cut(r.routeType, 40),
    stack: cut(r.stack, MAX.stack),
    userAgent: cut(r.userAgent, MAX.ua),
  };
}

export function alertText(e: ErrorInput, fp: string, release: string | null): string {
  return [
    `New ${e.source} error on OpenCaptable`,
    `Message: ${e.message}`,
    e.path ? `Path: ${e.path}` : null,
    e.digest ? `Digest: ${e.digest}` : null,
    `Fingerprint: ${fp}`,
    release ? `Release: ${release}` : null,
    "Only the first occurrence of an error triggers an alert. All occurrences are in public.app_errors.",
  ]
    .filter(Boolean)
    .join("\n");
}
