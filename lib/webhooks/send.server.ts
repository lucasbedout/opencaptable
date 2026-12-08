import "server-only";
import http from "node:http";
import https from "node:https";
import { DELIVERY_TIMEOUT_MS } from "./signing";
import { checkWebhookUrl, safeLookup, systemResolver, WebhookUrlError, type Resolver } from "./ssrf.server";

// One HTTP POST to a webhook endpoint. node:http(s) rather than fetch so the socket uses our
// checked DNS answer (safeLookup) and redirects are never followed. 10 s timeout overall.

export interface SendResult {
  ok: boolean;
  status: number | null;
  error: string | null;
}

export async function postWebhook(
  rawUrl: string,
  body: string,
  headers: Record<string, string>,
  opts: { hosted: boolean; resolver?: Resolver; timeoutMs?: number }
): Promise<SendResult> {
  let url: URL;
  try {
    url = checkWebhookUrl(rawUrl, opts.hosted);
  } catch (e) {
    return { ok: false, status: null, error: e instanceof WebhookUrlError ? e.message : "Invalid URL" };
  }
  const timeoutMs = opts.timeoutMs ?? DELIVERY_TIMEOUT_MS;
  const lib = url.protocol === "https:" ? https : http;

  return new Promise<SendResult>((resolve) => {
    let settled = false;
    const done = (r: SendResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const req = lib.request(
      url,
      {
        method: "POST",
        headers: { ...headers, "Content-Length": String(Buffer.byteLength(body)) },
        lookup: safeLookup(opts.hosted, opts.resolver ?? systemResolver) as never,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // Read (and drop) at most a little of the answer, then close.
        let seen = 0;
        res.on("data", (chunk: Buffer) => {
          seen += chunk.length;
          if (seen > 4096) res.destroy();
        });
        const finish = () =>
          done(
            status >= 200 && status < 300
              ? { ok: true, status, error: null }
              : { ok: false, status, error: status >= 300 && status < 400 ? `Redirect (${status}) not followed` : `HTTP ${status}` }
          );
        res.on("end", finish);
        res.on("close", finish);
        res.on("error", finish);
      }
    );
    const timer = setTimeout(() => {
      req.destroy();
      done({ ok: false, status: null, error: `Timed out after ${Math.round(timeoutMs / 1000)} s` });
    }, timeoutMs);
    req.on("error", (e: NodeJS.ErrnoException) => {
      const message = e.code === "EWEBHOOKBLOCKED" ? e.message : `Connection failed (${e.code ?? "error"})`;
      done({ ok: false, status: null, error: message.slice(0, 300) });
    });
    req.end(body);
  });
}
