"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RecoveryCodeForm, RecoveryCodesReveal } from "./recovery-codes";

type Stage = { kind: "loading" } | { kind: "enroll"; factorId: string; qr: string; secret: string } | { kind: "verify"; factorId: string };

/**
 * Enroll an authenticator app (TOTP) or verify it, then continue to `next` with an aal2 session.
 * `verifiedFactorId` comes from the server: when set, the verify form shows at once, with no
 * browser-side auth call before the person types the code.
 */
export function MfaClient({ next, verifiedFactorId = null }: { next: string; verifiedFactorId?: string | null }) {
  const router = useRouter();
  const [stage, setStage] = useState<Stage>(verifiedFactorId ? { kind: "verify", factorId: verifiedFactorId } : { kind: "loading" });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Recovery: codes shown once after a new enrollment, or the "lost authenticator" form.
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [codesError, setCodesError] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);

  useEffect(() => {
    if (verifiedFactorId) return;
    const supabase = createClient();
    let done = false;
    // If the auth client ever stalls again, say so instead of spinning forever.
    const stall = setTimeout(() => {
      if (!done) setError("This is taking too long. Reload the page, or sign out and back in.");
    }, 10_000);
    (async () => {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error) return setError(error.message);
      const verified = data.totp.find((f) => f.status === "verified");
      if (verified) return setStage({ kind: "verify", factorId: verified.id });
      // Drop half-finished enrollments, then start a fresh one.
      for (const f of data.all.filter((f) => f.factor_type === "totp" && f.status !== "verified")) {
        await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
      const { data: enrolled, error: enrollError } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        // Names must be unique per user: two tabs (or React dev double effects) would otherwise 422.
        friendlyName: `Authenticator ${new Date().toISOString().slice(0, 19).replace("T", " ")} ${Math.random().toString(36).slice(2, 6)}`,
      });
      if (enrollError || !enrolled) return setError(enrollError?.message ?? "Could not start enrollment");
      setStage({ kind: "enroll", factorId: enrolled.id, qr: enrolled.totp.qr_code, secret: enrolled.totp.secret });
    })()
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load your authenticator"))
      .finally(() => {
        done = true;
        clearTimeout(stall);
      });
    return () => clearTimeout(stall);
  }, [verifiedFactorId]);

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (stage.kind === "loading") return;
    setBusy(true);
    setError(null);
    const supabase = createClient();
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: stage.factorId, code: code.trim() });
    if (error) {
      setBusy(false);
      return setError(error.message);
    }
    if (stage.kind === "enroll") {
      // First verify of a new authenticator: issue recovery codes (voids any older set), shown once.
      try {
        const r = await fetch("/api/mfa/recovery-codes", { method: "POST" });
        const data = await r.json().catch(() => ({}));
        if (r.ok && Array.isArray(data.codes)) {
          setBusy(false);
          return setNewCodes(data.codes);
        }
        setCodesError(data.message ?? data.error ?? "Could not create recovery codes");
      } catch {
        setCodesError("Could not create recovery codes");
      }
      setBusy(false);
      return;
    }
    setBusy(false);
    router.push(next);
    router.refresh();
  };

  const goNext = () => {
    router.push(next);
    router.refresh();
  };
  if (newCodes) return <RecoveryCodesReveal codes={newCodes} onDone={goNext} />;
  if (codesError)
    return (
      <div className="space-y-3">
        <p className="text-sm">Your authenticator is on. Recovery codes could not be created ({codesError}). Create them later from this page.</p>
        <Button type="button" className="w-full" onClick={goNext}>
          Continue
        </Button>
      </div>
    );
  if (recovering) return <RecoveryCodeForm next={next} onCancel={() => setRecovering(false)} />;

  if (stage.kind === "loading") return <p className="text-sm text-muted-foreground">{error ?? "Loading..."}</p>;

  return (
    <form onSubmit={verify} className="space-y-4">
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
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Button type="submit" className="w-full" disabled={busy || code.trim().length !== 6}>
        {busy ? "Checking..." : stage.kind === "enroll" ? "Turn on and continue" : "Verify"}
      </Button>
      {stage.kind === "verify" && (
        <button type="button" className="w-full text-center text-xs text-muted-foreground hover:underline" onClick={() => setRecovering(true)}>
          Lost your authenticator? Use a recovery code
        </button>
      )}
    </form>
  );
}
