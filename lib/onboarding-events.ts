// Onboarding funnel events (pure helpers, no I/O; tested). Stored in public.onboarding_events by
// lib/onboarding-events.server.ts. Step names, a scrubbed error and the browser family only: never a
// cap-table value, an email or a token.
import { scrub } from "@/lib/monitoring";

export const ONBOARDING_EVENT_STEPS = [
  "signed_in",
  "company_created",
  "onboarding_viewed",
  "upload_ok",
  "upload_error",
  "drafts_created",
  "mfa_page_viewed",
  "mfa_enroll_started",
  "mfa_enroll_error",
  "mfa_verified",
  "first_apply",
] as const;
export type OnboardingStep = (typeof ONBOARDING_EVENT_STEPS)[number];

/** Steps a browser may report through POST /api/onboarding/event. The others are recorded by the server only. */
export const CLIENT_EVENT_STEPS = ["mfa_enroll_started", "mfa_enroll_error", "mfa_verified"] as const satisfies readonly OnboardingStep[];
export type ClientOnboardingStep = (typeof CLIENT_EVENT_STEPS)[number];

export function isClientStep(v: unknown): v is ClientOnboardingStep {
  return typeof v === "string" && (CLIENT_EVENT_STEPS as readonly string[]).includes(v);
}

/** Steps whose outcome is a failure. */
export function stepOk(step: OnboardingStep): boolean {
  return step !== "upload_error" && step !== "mfa_enroll_error";
}

export const MAX_DETAIL = 300;

/** An error message or a short note, scrubbed of emails, keys and tokens, at most 300 characters. */
export function cleanDetail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = scrub(v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim()).slice(0, MAX_DETAIL);
  return t || null;
}

/**
 * Browser and OS family from a User-Agent ("Safari iOS 18", "Chrome macOS", "Firefox Windows").
 * Major version of iOS / Android only: enough to spot a platform bug, not enough to fingerprint.
 */
export function userAgentFamily(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const os = /iPhone|iPad|iPod/.test(ua)
    ? `iOS${/OS (\d+)_/.exec(ua) ? " " + /OS (\d+)_/.exec(ua)![1] : ""}`
    : /Android/.test(ua)
      ? `Android${/Android (\d+)/.exec(ua) ? " " + /Android (\d+)/.exec(ua)![1] : ""}`
      : /Mac OS X|Macintosh/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /CrOS/.test(ua)
            ? "ChromeOS"
            : /Linux/.test(ua)
              ? "Linux"
              : "other OS";
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /SamsungBrowser\//.test(ua)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /CriOS\/|Chrome\/|Chromium\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua) || /AppleWebKit/.test(ua)
              ? "Safari"
              : "other browser";
  return `${browser} ${os}`.slice(0, 60);
}
