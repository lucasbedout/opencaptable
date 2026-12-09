"use client";

// The holder's own lines in the shareholder register (when the company keeps one and an account is
// linked to this login). Read through /api/register/me with the holder's own session: RLS returns
// their own account and lines only, and a statement to download
// (/api/register/me/statement, same rule). Renders nothing when there is no linked account.
import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type Me = {
  date: string;
  accounts: { id: string; account_number: number; display_name: string }[];
  classes: { id: string; name: string }[];
  holdings: { account_id: string; security_class_id: string; quantity: number }[];
  operations: { id: string; operation_number: number; kind: string; effective_date: string; inscription_date: string | null; lines: { account_id: string; security_class_id: string; quantity: number }[] }[];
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
  // A holder sees class names only (codes, prices and descriptions stay with the admins).
  const code = Object.fromEntries(me.classes.map((c) => [c.id, c.name]));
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
                  No. {o.operation_number} · inscribed {o.inscription_date ?? o.effective_date}
                  {o.inscription_date && o.inscription_date !== o.effective_date ? ` (effective ${o.effective_date})` : ""} · {o.kind}:{" "}
                  {o.lines.map((l) => `${l.quantity > 0 ? "+" : ""}${n(l.quantity)} ${code[l.security_class_id] ?? ""}`).join(", ")}
                </li>
              ))}
            </ul>
          </details>
        )}
        <p className="text-muted-foreground">
          Statement on {me.date}:{" "}
          {me.accounts.map((a) => (
            <span key={a.id} className="mr-3">
              {me.accounts.length > 1 ? `account ${a.account_number} ` : ""}
              <a className="text-primary underline" href={`/api/register/me/statement?format=pdf&date=${me.date}&account=${a.id}`}>PDF</a>{" "}
              <a className="text-primary underline" href={`/api/register/me/statement?format=xlsx&date=${me.date}&account=${a.id}`}>Excel</a>
            </span>
          ))}
        </p>
      </CardContent>
    </Card>
  );
}
