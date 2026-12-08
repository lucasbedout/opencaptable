// Startup: one check of the required environment (lib/env.ts). Missing variables are logged by
// name; requests then get a clear 503 from the middleware instead of a crash.
export async function register() {
  const { missingRequiredEnv, notConfiguredMessage } = await import("@/lib/env");
  const missing = missingRequiredEnv();
  if (missing.length) console.error(`[env] ${notConfiguredMessage(missing)}`);
}

// Server errors (render, route handlers, server actions, middleware) go to lib/monitoring.server.ts.
export async function onRequestError(
  err: unknown,
  request: { path: string; method: string },
  context: { routerKind: string; routePath: string; routeType: string },
) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Without a database there is nowhere to record it (the 503 already says why).
  const { missingRequiredEnv } = await import("@/lib/env");
  if (missingRequiredEnv().length) return;
  const { recordError } = await import("@/lib/monitoring.server");
  const { cleanErrorInput } = await import("@/lib/monitoring");
  const e = err as { message?: string; stack?: string; digest?: string };
  const input = cleanErrorInput(
    { message: e?.message ?? String(err), stack: e?.stack, digest: e?.digest, path: `${request.method} ${context.routePath || request.path}`, routeType: context.routeType },
    "server",
  );
  if (input) await recordError(input);
}
