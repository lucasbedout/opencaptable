import "server-only";
import { after } from "next/server";

// Called by routes that write company data. The write already queued its webhook deliveries (the
// webhook_emit trigger, same transaction); this sends them after the response is sent, so the
// caller never waits and a delivery error never reaches it. Whatever this misses, the retry cron
// (/api/cron/webhooks) sends.

export function kickWebhooks(companyId: string | null | undefined): void {
  if (!companyId) return;
  try {
    after(async () => {
      try {
        const { deliverDue } = await import("./deliver.server");
        await deliverDue(companyId, { limit: 25 });
      } catch (e) {
        console.error("[webhooks] background delivery failed:", e instanceof Error ? e.message : e);
      }
    });
  } catch {
    // Outside a request scope (scripts, tests): the cron delivers.
  }
}
