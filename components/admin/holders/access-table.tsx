"use client";

// Register accounts and the login each one opens for. Linking is what shows a person their equity,
// so a person is always named before it happens; nothing links by itself.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { AccessTag } from "@/components/admin/holders/access-tag";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { AccessRow } from "@/lib/register/holder-equity.server";
import type { AccessMember } from "@/lib/register/holder-access";
import { postJson } from "@/lib/upload-document";

type Ask = { kind: "link"; row: AccessRow; member: AccessMember } | { kind: "unlink"; row: AccessRow } | { kind: "invite"; list: { row: AccessRow; email: string }[] };
type Invited = { invited: { id: string }; emailSent?: boolean };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const patch = (id: string, p: Record<string, unknown>) => postJson("/api/admin/register/setup", { action: "update_account", id, patch: p });

export function AccessTable({ rows, members }: { rows: AccessRow[]; members: AccessMember[] }) {
  const router = useRouter();
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);

  const emailOf = (r: AccessRow) => (emails[r.accountId] ?? r.email ?? "").trim().toLowerCase();
  const ready = rows.filter((r) => r.access.state === "ready").map((row) => ({ row, email: row.email! }));

  const run = async () => {
    if (!ask) return;
    setBusy(true);
    const out: string[] = [];
    try {
      if (ask.kind === "link") await patch(ask.row.accountId, { user_id: ask.member.user_id });
      else if (ask.kind === "unlink") await patch(ask.row.accountId, { user_id: null });
      else
        // One at a time: an address that fails is reported and the others still go.
        for (const { row, email } of ask.list) {
          try {
            const r = await postJson<Invited>("/api/admin/members", { action: "invite", email, fullName: row.name, role: "holder" });
            await patch(row.accountId, { email, user_id: r.invited.id });
            if (!r.emailSent) out.push(`${row.name}: access is ready, but no email was sent. Tell them to sign in with ${email}.`);
          } catch (e) {
            out.push(`${row.name}: ${e instanceof Error ? e.message : "failed"}`);
          }
        }
    } catch (e) {
      out.push(`${"row" in ask ? `${ask.row.name}: ` : ""}${e instanceof Error ? e.message : "failed"}`);
    }
    setNotes(out);
    setBusy(false);
    setAsk(null);
    router.refresh();
  };

  const action = (r: AccessRow) => {
    const a = r.access;
    if (a.state === "active" || a.state === "invited")
      return (
        <Button variant="ghost" size="sm" onClick={() => setAsk({ kind: "unlink", row: r })}>
          Unlink
        </Button>
      );
    if (a.state === "match" || a.state === "check")
      return (
        <Button variant="outline" size="sm" onClick={() => setAsk({ kind: "link", row: r, member: a.member })}>
          Link
        </Button>
      );
    const email = emailOf(r);
    const known = members.find((m) => m.email.toLowerCase() === email);
    return (
      <Button variant="outline" size="sm" disabled={!EMAIL.test(email)} onClick={() => setAsk(known ? { kind: "link", row: r, member: known } : { kind: "invite", list: [{ row: r, email }] })}>
        {known ? "Link" : "Invite"}
      </Button>
    );
  };

  return (
    <>
      {ready.length > 1 && (
        <div className="mb-3 flex justify-end">
          <Button onClick={() => setAsk({ kind: "invite", list: ready })}>Invite {ready.length} people</Button>
        </div>
      )}
      {notes.length > 0 && (
        <Card role="status" className="mb-3 space-y-1 p-4 text-sm">
          {notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </Card>
      )}
      <Card className="overflow-x-auto p-4">
        <table className="w-full min-w-[620px] border-collapse text-[13px]">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="pb-1.5 font-normal">Register account</th>
              <th className="pb-1.5 pl-3 font-normal">Login</th>
              <th className="pb-1.5 pl-3 font-normal">Access</th>
              <th className="pb-1.5" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const a = r.access;
              return (
                <tr key={r.accountId} className="border-t border-line">
                  <td className="py-2">
                    <span className="font-medium">{r.name}</span>
                    <span className="block text-xs text-muted-foreground">Account {r.accountNumber}</span>
                  </td>
                  <td className="py-2 pl-3">
                    {"member" in a ? (
                      <>
                        {a.member.email}
                        {a.state === "check" && <span className="block text-xs text-muted-foreground">{a.member.full_name}</span>}
                      </>
                    ) : (
                      <Input
                        type="email"
                        aria-label={`Email of ${r.name}`}
                        placeholder="Email"
                        className="max-w-64"
                        value={emails[r.accountId] ?? r.email ?? ""}
                        onChange={(e) => setEmails((x) => ({ ...x, [r.accountId]: e.target.value }))}
                      />
                    )}
                  </td>
                  <td className="py-2 pl-3">
                    <AccessTag access={a} />
                  </td>
                  <td className="py-2 pl-3 text-right">{action(r)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <ConfirmDialog
        open={!!ask}
        busy={busy}
        onConfirm={run}
        onCancel={() => setAsk(null)}
        title={!ask ? "" : ask.kind === "link" ? `Link ${ask.row.name}?` : ask.kind === "unlink" ? `Unlink ${ask.row.name}?` : ask.list.length === 1 ? `Invite ${ask.list[0].row.name}?` : `Invite ${ask.list.length} people?`}
        confirmLabel={!ask ? "" : ask.kind === "link" ? "Link" : ask.kind === "unlink" ? "Unlink" : "Invite"}
        destructive={ask?.kind === "unlink"}
      >
        {ask?.kind === "link" && (
          <p>
            {ask.member.full_name ? `${ask.member.full_name}, ` : ""}
            {ask.member.email} will see the grants and signed documents of {ask.row.name}.
          </p>
        )}
        {ask?.kind === "unlink" && <p>They will no longer see this account. Their login stays.</p>}
        {ask?.kind === "invite" && (
          <ul className="space-y-1">
            {ask.list.map(({ row, email }) => (
              <li key={row.accountId} className="flex justify-between gap-4">
                <span className="text-foreground">{row.name}</span>
                <span>{email}</span>
              </li>
            ))}
          </ul>
        )}
      </ConfirmDialog>
    </>
  );
}
