"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// Authenticator recovery codes on /mfa: show a new set once, spend one when the phone is lost,
// regenerate from a verified session. Codes live only in this component's state: never stored in
// the browser, never logged.

/** A new set of codes, shown once. The person confirms they saved them before going on. */
export function RecoveryCodesReveal({ codes, onDone, doneLabel = "Continue" }: { codes: string[]; onDone: () => void; doneLabel?: string }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = codes.join("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const download = () => {
    const body = `Open Cap Table recovery codes\nEach code works once. Keep them somewhere safe.\n\n${text}\n`;
    const url = URL.createObjectURL(new Blob([body], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "opencaptable-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="text-sm font-medium">Save your recovery codes</p>
        <p className="text-xs text-muted-foreground">
          If you lose your device, one of these codes lets you set up a new second factor. Each code works once. You will not see them
          again.
        </p>
      </div>
      <ul className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-muted/50 p-3 font-mono text-sm" aria-label="Recovery codes">
        {codes.map((c) => (
          <li key={c} className="text-center">
            {c}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button type="button" variant="outline" className="flex-1" onClick={download}>
          Download .txt
        </Button>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I saved these codes
      </label>
      <Button type="button" className="w-full" disabled={!saved} onClick={onDone}>
        {doneLabel}
      </Button>
    </div>
  );
}

/** Spend a recovery code: removes the lost second factors (passkeys and authenticator), then /mfa sets up a new one. */
export function RecoveryCodeForm({ next, onCancel }: { next: string; onCancel: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/mfa/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim(), next }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        setError(data.message ?? data.error ?? "Could not use this code");
        setBusy(false);
        return;
      }
      // Full reload: the server page now sees no second factor and starts a new enrollment.
      window.location.assign(typeof data.redirect === "string" ? data.redirect : "/mfa");
    } catch {
      setError("Could not reach the server. Try again.");
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-sm">
        Enter one of the recovery codes you saved when you set up your second factor. Your passkeys and authenticator app stop
        working and you set up a new one.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="recovery-code">Recovery code</Label>
        <Input
          id="recovery-code"
          autoComplete="off"
          spellCheck={false}
          placeholder="XXXX-XXXX"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          maxLength={20}
          required
        />
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Button type="submit" className="w-full" disabled={busy || code.replace(/[\s-]/g, "").length !== 8}>
        {busy ? "Checking..." : "Use recovery code"}
      </Button>
      <button type="button" className="w-full text-center text-xs text-muted-foreground hover:underline" onClick={onCancel}>
        Back to the 6-digit code
      </button>
    </form>
  );
}

/** For a verified session: how many codes are left, and a new set on demand. */
export function RecoveryCodesManager({ initialRemaining }: { initialRemaining: number | null }) {
  const [remaining, setRemaining] = useState(initialRemaining);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const regenerate = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/mfa/recovery-codes", { method: "POST" });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !Array.isArray(data.codes)) {
        setError(data.message ?? data.error ?? "Could not create new codes");
      } else {
        setCodes(data.codes);
        setRemaining(data.codes.length);
      }
    } catch {
      setError("Could not reach the server. Try again.");
    }
    setBusy(false);
    setConfirming(false);
  };

  if (codes) return <RecoveryCodesReveal codes={codes} doneLabel="Done" onDone={() => setCodes(null)} />;

  return (
    <div className="mt-4 space-y-2 rounded-lg border border-border p-3">
      <p className="text-sm font-medium">Recovery codes</p>
      <p className="text-xs text-muted-foreground">
        {remaining === null
          ? "Use a recovery code if you lose your passkey or authenticator."
          : remaining === 0
            ? "You have no recovery codes left. Create a new set now."
            : `${remaining} recovery code${remaining === 1 ? "" : "s"} left.`}
      </p>
      {confirming ? (
        <div className="space-y-2">
          <p className="text-xs">Your current codes stop working. Continue?</p>
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="button" size="sm" onClick={regenerate} disabled={busy}>
              {busy ? "Creating..." : "Create new codes"}
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(true)}>
          Regenerate recovery codes
        </Button>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
