"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function CreateCompanyForm() {
  const router = useRouter();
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
    const r = await fetch("/api/companies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, shortName, country, currency }),
    });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setError(d.message ?? d.error ?? "Could not create the company");
    router.push("/mfa?next=/onboarding");
    router.refresh();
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
