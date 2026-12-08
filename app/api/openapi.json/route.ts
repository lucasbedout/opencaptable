// GET /api/openapi.json -> OpenAPI 3.1 document of the agent REST API, the exports and the health
// check, generated from the tool definitions (lib/openapi.ts). Public: no auth, no company data.
// Cached by browsers and the CDN; built once per server URL per instance.
import { NextResponse } from "next/server";
import { TOOLS } from "@/lib/agent/tools";
import { kbUrl } from "@/lib/agent/knowledge";
import { buildOpenApi } from "@/lib/openapi";

export const dynamic = "force-dynamic";

const cache = new Map<string, string>();

/** The app's public origin: NEXT_PUBLIC_APP_URL when set (vercel env pull may add a literal \n), else this request's origin. */
function serverUrl(request: Request): string {
  const env = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\\n/g, "").trim();
  if (env) {
    try {
      return new URL(env).origin;
    } catch {
      // fall through to the request origin
    }
  }
  return new URL(request.url).origin;
}

export async function GET(request: Request) {
  const url = serverUrl(request);
  let body = cache.get(url);
  if (!body) {
    body = JSON.stringify(buildOpenApi(TOOLS, { serverUrl: url, kbUrl: kbUrl() }));
    cache.set(url, body);
  }
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
