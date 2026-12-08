"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { reportError } from "@/lib/report-error";

export function CreateCompanyForm() {
  const [name, setName] = useState("");
  const [shortName, setShortName] = useState("");
  const [country, setCountry] = useState("FR");
  const [currency, setCurrency] = useState("EUR");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/companies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, shortName, country, currency }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setBusy(false);
        const message = d.message ?? d.error ?? "Could not create the company";
        reportError(new Error(`${r.status} ${message}`), "create company");
        return setError(message);
      }
    } catch (e) {
      setBusy(false);
      reportError(e instanceof Error ? e : new Error(String(e)), "create company");
      return setError("Could not reach the server. Check your connection and try again.");
    }
    // Step 2 (import). A full navigation, replacing this form in the history: "Back" never shows the
    // form again (a second submit created a second company on launch day).
    window.location.replace("/onboarding");
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      {error && <p className="p-3 rounded-md bg-destructive/10 text-destructive text-sm">{error}</p>}
      <div className="space-y-1.5">
        <Label htmlFor="name">Legal name</Label>
        <Input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Test SAS" required minLength={2} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="short">Short name (shown in headings)</Label>
        <Input id="short" value={shortName} onChange={(e) => setShortName(e.target.value)} placeholder="Acme" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="country">Country (ISO code)</Label>
          <Input id="country" value={country} onChange={(e) => setCountry(e.target.value)} maxLength={2} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="currency">Currency</Label>
          <Input id="currency" value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} />
        </div>
      </div>
      <Button type="submit" className="w-full" disabled={busy || name.trim().length < 2}>
        {busy ? "Creating..." : "Create company"}
      </Button>
    </form>
  );
}
