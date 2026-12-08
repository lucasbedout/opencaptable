"use client";

import { useState } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";

/**
 * Owner only: reset another member's second factor (lost device, no recovery code left).
 * POST /api/admin/members/reset-mfa. The server checks every rule again.
 */
export function ResetMfaButton({ memberId, memberName }: { memberId: string; memberName: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const reset = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/admin/members/reset-mfa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: memberId }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) setError(data.message ?? data.error ?? "Could not reset the authenticator");
      else setDone(true);
    } catch {
      setError("Could not reach the server. Try again.");
    }
    setBusy(false);
  };

  const close = () => {
    setOpen(false);
    setError(null);
    setDone(false);
  };

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7 text-muted-foreground hover:text-foreground"
        title="Reset authenticator"
        aria-label={`Reset authenticator of ${memberName}`}
        onClick={() => setOpen(true)}
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
      </Button>
      <ConfirmDialog
        open={open}
        title={done ? "Authenticator reset" : `Reset the authenticator of ${memberName}?`}
        confirmLabel={done ? "Close" : "Reset authenticator"}
        destructive={!done}
        busy={busy}
        onConfirm={done ? close : reset}
        onCancel={close}
      >
        {done ? (
          <p>
            {memberName} is signed out everywhere. Their passkeys, authenticator and recovery codes no longer work. They set up a new
            second factor when they next apply drafts or open the admin. Tell them yourself: no email is sent.
          </p>
        ) : (
          <div className="space-y-2">
            <p>Use this only after you confirmed who is asking, for example on a call you started.</p>
            <p>
              Their passkeys, authenticator and recovery codes stop working and they are signed out everywhere. They set up a new
              second factor when they next apply drafts or open the admin. The reset is recorded in Activity.
            </p>
          </div>
        )}
        {error && <p className="mt-2 text-destructive">{error}</p>}
      </ConfirmDialog>
    </>
  );
}
