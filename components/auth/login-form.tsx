"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Mail, ArrowRight, CheckCircle2, Shield } from "lucide-react";
import { allowedEmailDomains, domainsLabel, mayRequestLink } from "@/lib/auth-config";

const HOSTED = process.env.NEXT_PUBLIC_HOSTED_MODE === "true";
const GOOGLE = process.env.NEXT_PUBLIC_GOOGLE_AUTH === "true";

export function LoginForm({ next = "/dashboard", mode = "login" }: { next?: string; mode?: "login" | "signup" }) {
  const [email, setEmail] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);

    if (!HOSTED && !mayRequestLink(email)) {
      setError(allowedEmailDomains().length ? `Only ${domainsLabel()} addresses can access this app.` : "Enter a valid email address.");
      setIsLoading(false);
      return;
    }

    try {
      // The server sends the link (rate-limited); the callback decides access.
      const r = await fetch("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, next }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setError(d.message ?? d.error ?? "Could not send the link");
      else setSent(true);
    } catch {
      setError("An unexpected error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  const google = async () => {
    const supabase = createClient();
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${window.location.origin}/api/auth/callback?next=${encodeURIComponent(next)}` },
    });
    if (error) setError(error.message);
  };

  if (sent) {
    return (
      <div className="text-center space-y-4">
        <div className="inline-flex items-center justify-center rounded-full bg-primary/10 p-3">
          <CheckCircle2 className="h-6 w-6 text-primary" />
        </div>
        <div className="space-y-1">
          <p className="font-medium">Check your email</p>
          <p className="text-sm text-muted-foreground">
            We sent a magic link to <strong>{email}</strong>
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setSent(false);
            setEmail("");
          }}
          className="text-sm text-primary hover:underline"
        >
          Use a different email
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && <div className="p-3 rounded-md bg-destructive/10 text-destructive text-sm">{error}</div>}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="email" className="flex items-center gap-2">
            <Mail className="h-3.5 w-3.5 text-muted-foreground" />
            {mode === "signup" ? "Work email" : "Email"}
          </Label>
          <Input
            id="email"
            type="email"
            placeholder={!HOSTED && allowedEmailDomains().length ? `you@${allowedEmailDomains()[0]}` : "you@company.com"}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
          />
        </div>

        <Button type="submit" className="w-full" disabled={isLoading}>
          {isLoading ? (
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary-foreground border-t-transparent" />
          ) : (
            <>
              {mode === "signup" ? "Email me a sign-up link" : "Send Magic Link"}
              <ArrowRight className="ml-2 h-4 w-4" />
            </>
          )}
        </Button>
      </form>

      {GOOGLE && (
        <Button type="button" variant="outline" className="w-full" onClick={google}>
          Continue with Google
        </Button>
      )}

      <div className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <Shield className="h-3 w-3" />
        <span>
          {HOSTED
            ? mode === "signup"
              ? "Free. Your company's data is isolated from every other company."
              : "Members of a company only see what that company shares with them."
            : allowedEmailDomains().length
              ? `Restricted to ${domainsLabel()} team members`
              : "Invite-only: ask an admin to add you"}
        </span>
      </div>
    </div>
  );
}
