"use client";

import { useState } from "react";
import { UserPlus } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Invite by email: an admin (co-manages the cap table) or a holder (sees only their own grants). */
export function InviteCard({ onInvited }: { onInvited: () => void }) {
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState<"holder" | "admin">("holder");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const r = await fetch("/api/admin/members", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "invite", email, fullName, role }),
    });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setMessage({ ok: false, text: d.message ?? d.error ?? "Invite failed" });
    const link = typeof d.signInUrl === "string" ? ` Sign-in link to share: ${d.signInUrl}` : "";
    setMessage(
      d.emailSent
        ? { ok: true, text: `Invitation sent to ${email}.` }
        : d.emailPaused
          ? { ok: false, text: `${d.emailPaused}${link}` }
          : { ok: true, text: `${email} added. The email could not be sent: they can sign in at the login page.${link}` }
    );
    setEmail("");
    setFullName("");
    onInvited();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <UserPlus className="h-5 w-5" />
          Invite
        </CardTitle>
        <CardDescription>
          Holders see only their own grants. Admins manage the whole cap table (with a second factor: passkey or authenticator app). Each person
          accepts the invitation after signing in; until then they see nothing.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
          <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" className="w-60" aria-label="Email" />
          <Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Full name (optional)" className="w-48" aria-label="Full name" />
          <select value={role} onChange={(e) => setRole(e.target.value as "holder" | "admin")} className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="Role">
            <option value="holder">Holder</option>
            <option value="admin">Admin</option>
          </select>
          <Button type="submit" size="sm" disabled={busy || !email}>
            {busy ? "Sending..." : "Send invite"}
          </Button>
        </form>
        {message && <p className={`mt-2 text-sm ${message.ok ? "text-success" : "text-destructive"}`}>{message.text}</p>}
      </CardContent>
    </Card>
  );
}
