"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { VestingTerms } from "@/lib/company-facts";
import { describeVestingTerms, preselectedVesting } from "@/lib/vesting-templates";
import { VestingFields, vestingChoiceError, vestingRequestBody, type VestingChoice } from "@/components/admin/vesting-fields";

/**
 * Company default vesting: preselected in every grant form, and the vesting of grants that carry
 * no terms of their own. Saved as a dated company fact (audited, append-only).
 */
export function DefaultVestingCard({ current }: { current: VestingTerms | null }) {
  const router = useRouter();
  const [choice, setChoice] = useState<VestingChoice>(() => preselectedVesting(current));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const invalid = vestingChoiceError(choice);
    if (invalid) return setError(invalid);
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const r = await fetch("/api/admin/default-vesting", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vesting: vestingRequestBody(choice) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? "Could not save");
      setSaved("Saved. New grants preselect this vesting.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Default vesting</CardTitle>
        <CardDescription>
          {current
            ? `Recorded: ${describeVestingTerms(current)}. `
            : "Not recorded yet. Grants without their own vesting show \"Vesting not recorded\" until you set it. "}
          The default is preselected when a grant is added, and applies to grants that carry no vesting of their own.
          Each change is dated and kept in the activity log.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="space-y-3 max-w-xl">
          <VestingFields idPrefix="default-vesting" label="Default vesting template" value={choice} onChange={setChoice} />
          {error && <p className="text-sm text-destructive">{error}</p>}
          {saved && <p className="text-sm text-success">{saved}</p>}
          <Button type="submit" size="sm" disabled={busy}>
            {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Save default vesting
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
