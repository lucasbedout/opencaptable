"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { reportError } from "@/lib/report-error";

interface Invitation {
  companyId: string;
  companyName: string;
  inviterEmail: string | null;
}

export function InvitationCards({ invitations, warning }: { invitations: Invitation[]; warning: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const answer = async (companyId: string, action: "accept" | "decline") => {
    setBusy(`${companyId}:${action}`);
    setError(null);
    try {
      const r = await fetch("/api/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId, action }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setBusy(null);
        const message = d.message ?? d.error ?? "Something went wrong. Try again.";
        reportError(new Error(`${r.status} ${message}`), `invitation ${action}`);
        return setError(message);
      }
      // A full navigation: the next invitation, the dashboard of the company just accepted, or onboarding.
      window.location.replace(typeof d.next === "string" && d.next.startsWith("/") ? d.next : "/dashboard");
    } catch (e) {
      setBusy(null);
      reportError(e instanceof Error ? e : new Error(String(e)), `invitation ${action}`);
      setError("Could not reach the server. Check your connection and try again.");
    }
  };

  return (
    <div className="space-y-4">
      {error && <p className="p-3 rounded-md bg-destructive/10 text-destructive text-sm">{error}</p>}
      {invitations.map((inv) => (
        <Card key={inv.companyId} data-testid="invitation-card">
          <CardHeader>
            <CardTitle>{inv.companyName} invited you.</CardTitle>
            <CardDescription>Invited by {inv.inviterEmail ?? "an admin of this company"}.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{warning}</p>
            <div className="flex gap-3">
              <Button onClick={() => answer(inv.companyId, "accept")} disabled={busy !== null}>
                {busy === `${inv.companyId}:accept` ? "Accepting..." : "Accept"}
              </Button>
              <Button variant="outline" onClick={() => answer(inv.companyId, "decline")} disabled={busy !== null}>
                {busy === `${inv.companyId}:decline` ? "Declining..." : "Decline"}
              </Button>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
