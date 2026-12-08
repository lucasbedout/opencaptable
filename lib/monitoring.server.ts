import "server-only";
// Error monitoring, no third-party service: errors are stored in public.app_errors (service role)
// and the first occurrence of a new error (by fingerprint, in 24 hours) sends an alert:
//   - email through Resend when RESEND_API_KEY and ALERT_EMAIL are set (ALERT_FROM optional);
//   - a JSON POST { text } to ALERT_WEBHOOK_URL (Slack incoming webhook format) when set.
// Never throws: monitoring must not break the request it reports on.
import { createAdminClient } from "@/lib/supabase/admin";
import { alertText, fingerprint, type ErrorInput } from "./monitoring";

const release = () => process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null;

export async function sendAlert(text: string): Promise<boolean> {
  let sent = false;
  const key = process.env.RESEND_API_KEY?.trim();
  const to = process.env.ALERT_EMAIL?.trim();
  if (key && to) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.ALERT_FROM?.trim() || "OpenCaptable alerts <alerts@mail.opencaptable.dev>",
        to: to.split(",").map((s) => s.trim()),
        subject: text.split("\n")[0] + ": " + (text.split("\n")[1] ?? "").replace(/^Message: /, "").slice(0, 80),
        text,
      }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    sent ||= !!r?.ok;
  }
  const hook = process.env.ALERT_WEBHOOK_URL?.trim();
  if (hook) {
    const r = await fetch(hook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(5000) }).catch(() => null);
    sent ||= !!r?.ok;
  }
  return sent;
}

export async function recordError(e: ErrorInput): Promise<void> {
  try {
    const db = createAdminClient();
    const fp = fingerprint(e.source, e.message, e.path);
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { count } = await db.from("app_errors").select("id", { count: "exact", head: true }).eq("fingerprint", fp).gte("created_at", since);
    const isNew = (count ?? 0) === 0;
    const alerted = isNew ? await sendAlert(alertText(e, fp, release())) : false;
    await db.from("app_errors").insert({
      source: e.source,
      fingerprint: fp,
      message: e.message,
      path: e.path ?? null,
      digest: e.digest ?? null,
      route_type: e.routeType ?? null,
      stack: e.stack ?? null,
      user_agent: e.userAgent ?? null,
      release: release(),
      alerted,
    });
  } catch (err) {
    console.error("[monitoring] could not record an error", err);
  }
}
