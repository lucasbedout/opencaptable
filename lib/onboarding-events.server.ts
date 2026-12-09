import "server-only";
// Onboarding funnel: record one step (public.onboarding_events, service role only). Never throws and
// never slows the request it reports on for long: tracking must not break onboarding.
// Read the funnel with the onboarding_funnel view (docs/runbook.md, "Onboarding funnel").
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { UUID_RE } from "@/lib/tenant-db";
import { cleanDetail, stepOk, userAgentFamily, type OnboardingStep } from "@/lib/onboarding-events";

export async function recordOnboardingEvent(e: {
  userId: string;
  step: OnboardingStep;
  companyId?: string | null;
  detail?: string | null;
  ok?: boolean;
  userAgent?: string | null;
}): Promise<void> {
  try {
    if (!UUID_RE.test(e.userId)) return;
    let ua = e.userAgent;
    if (ua === undefined) ua = await headers().then((h) => h.get("user-agent"), () => null);
    const { error } = await createAdminClient()
      .from("onboarding_events")
      .insert({
        user_id: e.userId,
        company_id: e.companyId && UUID_RE.test(e.companyId) ? e.companyId : null,
        step: e.step,
        ok: e.ok ?? stepOk(e.step),
        detail: cleanDetail(e.detail),
        user_agent: userAgentFamily(ua),
      });
    if (error) console.error("[onboarding-events]", error.message);
  } catch (err) {
    console.error("[onboarding-events] could not record a step", err);
  }
}

/** Has anyone in this company reached `step` already? (first_apply is recorded once per company.) */
export async function companyStepSeen(companyId: string, step: OnboardingStep): Promise<boolean> {
  try {
    if (!UUID_RE.test(companyId)) return true;
    const { count } = await createAdminClient()
      .from("onboarding_events")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyId)
      .eq("step", step);
    return (count ?? 0) > 0;
  } catch {
    return true;
  }
}
