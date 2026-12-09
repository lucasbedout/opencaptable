"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Fingerprint, KeyRound, Smartphone } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { newFactorName, type SecondFactorType } from "@/lib/mfa-factors";
import { reportError } from "@/lib/report-error";
import { RecoveryCodeForm, RecoveryCodesReveal } from "./recovery-codes";

type Factor = { id: string; type: SecondFactorType };
type Stage =
  | { kind: "choose" }
  | { kind: "loading" }
  | { kind: "enroll"; factorId: string; qr: string; secret: string }
  | { kind: "verify" };

/** Onboarding funnel: a step only the browser sees (POST /api/onboarding/event). Best effort. */
function track(step: "mfa_enroll_started" | "mfa_enroll_error" | "mfa_verified", factorType: SecondFactorType, detail?: string) {
  try {
    void fetch("/api/onboarding/event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ step, factorType, detail }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* tracking must never break the page */
  }
}

/** An error shown on /mfa: tracked in the funnel and sent to monitoring with its context. */
function failed(factorType: SecondFactorType, what: string, message: string) {
  track("mfa_enroll_error", factorType, `${what}: ${message}`);
  reportError(new Error(`${what}: ${message}`), `mfa ${factorType}`);
}

/** Can this browser use a passkey (WebAuthn)? */
function passkeySupported(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" && !!navigator.credentials;
}

/** Plain words for the errors people actually hit with passkeys. */
function passkeyMessage(e: { name?: string; message?: string; code?: string } | null | undefined): string {
  const name = `${e?.name ?? ""} ${e?.code ?? ""}`;
  const msg = e?.message ?? "";
  if (/NotAllowed|ERROR_CEREMONY_ABORTED|cancel|timed out/i.test(name + msg)) return "Cancelled or timed out. Try again, or use an authenticator app.";
  if (/InvalidState|ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED|already registered/i.test(name + msg)) return "This device already has a passkey for your account. Use it to verify, or use an authenticator app.";
  if (/disabled|not enabled/i.test(msg)) return "Passkeys are not available on this server yet. Use an authenticator app.";
  return msg || "The passkey did not work. Try again, or use an authenticator app.";
}

/**
 * supabase-js asks for a roaming security key by default (hints "security-key", attachment
 * "cross-platform"): Face ID, Touch ID and Windows Hello would never be offered. Ask for this
 * device's own authenticator, with biometrics or the device PIN.
 */
type WebAuthnApi = ReturnType<typeof createClient>["auth"]["mfa"]["webauthn"];
const PLATFORM_CREATE: NonNullable<Parameters<WebAuthnApi["register"]>[1]> = {
  hints: ["client-device"],
  authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", requireResidentKey: false, userVerification: "required" },
  attestation: "none",
};
// Partial on purpose: supabase-js merges it over the server's request options (challenge included).
const PLATFORM_REQUEST = { hints: ["client-device"], userVerification: "required" } as unknown as NonNullable<Parameters<WebAuthnApi["authenticate"]>[1]>;

/** Rejects after `ms` so a stuck auth call shows an error instead of spinning forever. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} took too long. Reload the page, or sign out and back in.`)), ms))]);
}

/**
 * Add or verify a second factor, then continue to `next` with an aal2 session.
 * `factors` (verified ones) come from the server, so the right screen shows at once:
 * - none: choose a passkey (Face ID / Touch ID / this device; first when the browser supports it) or
 *   an authenticator app. The first verified factor of either kind issues the recovery codes.
 * - some: verify with whichever the person has (passkey button, 6-digit code, or both).
 * `staleFactorIds`: half-finished enrollments, dropped before a new one starts.
 * `passkeys`: the server has WebAuthn MFA on (MFA_PASSKEYS). Off: new enrollments are authenticator
 * apps only; an existing passkey can still be used to verify.
 */
export function MfaClient({
  next,
  factors = [],
  staleFactorIds = [],
  passkeys = false,
}: {
  next: string;
  factors?: Factor[];
  staleFactorIds?: string[];
  passkeys?: boolean;
}) {
  const router = useRouter();
  const passkey = factors.find((f) => f.type === "webauthn") ?? null;
  const totp = factors.find((f) => f.type === "totp") ?? null;
  const [stage, setStage] = useState<Stage>(factors.length ? { kind: "verify" } : { kind: "choose" });
  const [canPasskey, setCanPasskey] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Recovery: codes shown once after the first enrollment, or the "lost it" form.
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [codesError, setCodesError] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);

  useEffect(() => setCanPasskey(passkeySupported()), []);
  const offerPasskey = passkeys && canPasskey;

  const goNext = () => {
    router.push(next);
    router.refresh();
  };

  /** After the FIRST verified factor: recovery codes (voids any older set), shown once. */
  const afterFirstFactor = async () => {
    try {
      const r = await fetch("/api/mfa/recovery-codes", { method: "POST" });
      const data = await r.json().catch(() => ({}));
      if (r.ok && Array.isArray(data.codes)) return setNewCodes(data.codes);
      setCodesError(data.message ?? data.error ?? "Could not create recovery codes");
    } catch {
      setCodesError("Could not create recovery codes");
    }
  };

  const startTotp = async () => {
    setError(null);
    setStage({ kind: "loading" });
    track("mfa_enroll_started", "totp");
    try {
      const supabase = createClient();
      // Drop half-finished enrollments (ids from the server), then start a fresh one.
      for (const id of staleFactorIds) await within(supabase.auth.mfa.unenroll({ factorId: id }), 10_000, "Cleaning up");
      const { data, error: enrollError } = await within(
        supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: newFactorName("totp") }),
        15_000,
        "Starting the authenticator setup"
      );
      if (enrollError || !data) throw new Error(enrollError?.message ?? "Could not start the authenticator setup");
      setStage({ kind: "enroll", factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not start the authenticator setup";
      failed("totp", "enroll", message);
      setError(message);
      setStage({ kind: "choose" });
    }
  };

  const startPasskey = async () => {
    setError(null);
    setBusy(true);
    track("mfa_enroll_started", "webauthn");
    try {
      const supabase = createClient();
      for (const id of staleFactorIds) await within(supabase.auth.mfa.unenroll({ factorId: id }), 10_000, "Cleaning up");
      const { error: regError } = await supabase.auth.mfa.webauthn.register({ friendlyName: newFactorName("webauthn") }, PLATFORM_CREATE);
      if (regError) throw regError;
      track("mfa_verified", "webauthn");
      await afterFirstFactor();
    } catch (e) {
      const message = passkeyMessage(e as { name?: string; message?: string; code?: string });
      failed("webauthn", "register", (e as Error)?.message || message);
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const verifyPasskey = async () => {
    if (!passkey) return;
    setError(null);
    setBusy(true);
    try {
      const { error: authError } = await createClient().auth.mfa.webauthn.authenticate({ factorId: passkey.id }, PLATFORM_REQUEST);
      if (authError) throw authError;
      track("mfa_verified", "webauthn");
      goNext();
    } catch (e) {
      const message = passkeyMessage(e as { name?: string; message?: string; code?: string });
      failed("webauthn", "verify", (e as Error)?.message || message);
      setError(message);
      setBusy(false);
    }
  };

  const verifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const factorId = stage.kind === "enroll" ? stage.factorId : totp?.id;
    if (!factorId) return;
    setBusy(true);
    setError(null);
    try {
      const { error: verifyError } = await within(
        createClient().auth.mfa.challengeAndVerify({ factorId, code: code.trim() }),
        15_000,
        "Checking the code"
      );
      if (verifyError) throw new Error(verifyError.message);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not check the code";
      if (stage.kind === "enroll") failed("totp", "verify", message);
      setBusy(false);
      return setError(message);
    }
    track("mfa_verified", "totp");
    if (stage.kind === "enroll") {
      await afterFirstFactor();
      setBusy(false);
      return;
    }
    setBusy(false);
    goNext();
  };

  if (newCodes) return <RecoveryCodesReveal codes={newCodes} onDone={goNext} />;
  if (codesError)
    return (
      <div className="space-y-3">
        <p className="text-sm">Your second factor is on. Recovery codes could not be created ({codesError}). Create them later from this page.</p>
        <Button type="button" className="w-full" onClick={goNext}>
          Continue
        </Button>
      </div>
    );
  if (recovering) return <RecoveryCodeForm next={next} onCancel={() => setRecovering(false)} />;

  if (stage.kind === "loading") return <p className="text-sm text-muted-foreground">{error ?? "Loading..."}</p>;

  if (stage.kind === "choose")
    return (
      <div className="space-y-3">
        {offerPasskey && (
          <Button type="button" className="w-full justify-start gap-2" onClick={startPasskey} disabled={busy}>
            <Fingerprint className="h-4 w-4" />
            {busy ? "Waiting for your device..." : "Use Face ID / Touch ID / this device"}
          </Button>
        )}
        <Button type="button" variant={offerPasskey ? "outline" : "default"} className="w-full justify-start gap-2" onClick={startTotp} disabled={busy}>
          <Smartphone className="h-4 w-4" />
          Use an authenticator app
        </Button>
        <p className="text-xs text-muted-foreground">
          {offerPasskey
            ? "A passkey stays on this device (or your password manager) and unlocks with your face, fingerprint or PIN."
            : "Any authenticator app works: 1Password, Google Authenticator, Authy..."}
        </p>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    );

  const showCode = stage.kind === "enroll" || !!totp;
  return (
    <div className="space-y-4">
      {stage.kind === "verify" && passkey && (
        <Button type="button" className="w-full justify-start gap-2" onClick={verifyPasskey} disabled={busy || !canPasskey}>
          <Fingerprint className="h-4 w-4" />
          {busy ? "Waiting for your device..." : "Verify with your passkey"}
        </Button>
      )}
      {stage.kind === "verify" && passkey && !canPasskey && (
        <p className="text-xs text-muted-foreground">This browser cannot use passkeys. {totp ? "Use your authenticator code below." : "Open this page on the device that holds your passkey."}</p>
      )}
      {showCode && (
        <form onSubmit={verifyCode} className="space-y-4">
          {stage.kind === "enroll" && (
            <div className="space-y-3">
              <p className="text-sm">Scan this code with an authenticator app (1Password, Google Authenticator, Authy...).</p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={stage.qr} alt="Authenticator QR code" className="mx-auto h-44 w-44 bg-white p-2 rounded" />
              <p className="text-xs text-muted-foreground break-all">
                Or enter this key: <code>{stage.secret}</code>
              </p>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="code">6-digit code</Label>
            <Input
              id="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              pattern="[0-9]{6}"
              maxLength={6}
              required
            />
          </div>
          <Button type="submit" variant={stage.kind === "verify" && passkey ? "outline" : "default"} className="w-full" disabled={busy || code.trim().length !== 6}>
            {busy ? "Checking..." : stage.kind === "enroll" ? "Turn on and continue" : "Verify"}
          </Button>
        </form>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {stage.kind === "enroll" && (
        <button type="button" className="w-full text-center text-xs text-muted-foreground hover:underline" onClick={() => setStage({ kind: "choose" })}>
          Back
        </button>
      )}
      {stage.kind === "verify" && (
        <button type="button" className="w-full text-center text-xs text-muted-foreground hover:underline" onClick={() => setRecovering(true)}>
          <KeyRound className="inline h-3 w-3 mr-1" />
          Lost your passkey or authenticator? Use a recovery code
        </button>
      )}
    </div>
  );
}

/** aal2 session without a passkey: add Face ID / Touch ID / this device as a second way to verify. */
export function AddPasskey() {
  const [canPasskey, setCanPasskey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setCanPasskey(passkeySupported()), []);
  if (!canPasskey) return null;
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const { error: regError } = await createClient().auth.mfa.webauthn.register({ friendlyName: newFactorName("webauthn") }, PLATFORM_CREATE);
      if (regError) throw regError;
      setDone(true);
    } catch (e) {
      const message = passkeyMessage(e as { name?: string; message?: string; code?: string });
      reportError(new Error(`add passkey: ${(e as Error)?.message || message}`), "mfa webauthn");
      setError(message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-4 space-y-2 rounded-lg border border-border p-3">
      <p className="text-sm font-medium">Passkey</p>
      {done ? (
        <p className="text-xs text-muted-foreground">Passkey added. Next time, verify with Face ID, Touch ID or this device.</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">Verify with Face ID, Touch ID or this device instead of typing a code.</p>
          <Button type="button" size="sm" variant="outline" onClick={add} disabled={busy} className="gap-2">
            <Fingerprint className="h-4 w-4" />
            {busy ? "Waiting for your device..." : "Add a passkey"}
          </Button>
        </>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
