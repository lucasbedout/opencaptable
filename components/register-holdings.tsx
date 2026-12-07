"use client";

// The holder's own lines in the shareholder register (when the company keeps one and an account is
// linked to this login). Read through /api/register/me with the holder's own session: RLS returns
// their own account and lines only. Renders nothing when there is no linked account.
import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type Me = {
  date: string;
  accounts: { id: string; account_number: number; display_name: string }[];
  classes: { id: string; code: string; name: string }[];
  holdings: { account_id: string; security_class_id: string; quantity: number }[];
  operations: { id: string; operation_number: number; kind: string; effective_date: string; lines: { account_id: string; security_class_id: string; quantity: number }[] }[];
};

export function RegisterHoldings() {
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/register/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => live && setMe(d))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  if (!me || me.accounts.length === 0) return null;
  const code = Object.fromEntries(me.classes.map((c) => [c.id, `${c.code} (${c.name})`]));
  const n = (v: number) => v.toLocaleString("fr-FR");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Your securities in the share register</CardTitle>
        <CardDescription>
          Account {me.accounts.map((a) => `no. ${a.account_number}`).join(", ")}, as of {me.date}. Movements are recorded by your company.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {me.holdings.length === 0 ? (
          <p className="text-muted-foreground">No securities held on this date.</p>
        ) : (
          <ul>
            {me.holdings.map((h) => (
              <li key={h.account_id + h.security_class_id}>
                <span className="font-mono">{n(h.quantity)}</span> {code[h.security_class_id] ?? "securities"}
              </li>
            ))}
          </ul>
        )}
        {me.operations.length > 0 && (
          <details>
            <summary className="cursor-pointer text-muted-foreground">Your movements ({me.operations.length})</summary>
            <ul className="mt-2 space-y-1">
              {me.operations.map((o) => (
                <li key={o.id}>
                  No. {o.operation_number} · {o.effective_date} · {o.kind}:{" "}
                  {o.lines.map((l) => `${l.quantity > 0 ? "+" : ""}${n(l.quantity)} ${code[l.security_class_id]?.split(" ")[0] ?? ""}`).join(", ")}
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
