"use client";

import { InfoHint } from "@/components/ui/info-hint";
import { useCallback, useEffect, useState } from "react";
import { Bot, Copy, Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { slugifyTokenName, TOKEN_NAME_HINT, TOKEN_NAME_MAX, tokenNameError } from "@/lib/token-name";
import { useBrand } from "@/components/company-brand";
import { formatDateTime } from "@/lib/date-only";

interface AgentRow {
  id: string;
  name: string;
  scopes: string[];
  mode: "approval" | "live";
  client_name: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** Agent tokens of this company. Owners create, switch mode and revoke; admins see the list. */
export function AgentsCard({ appUrl, isOwner }: { appUrl: string; isOwner: boolean }) {
  const { locale } = useBrand();
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [name, setName] = useState("");
  const [write, setWrite] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [touched, setTouched] = useState(false);
  const nameError = tokenNameError(name);

  const load = useCallback(() => {
    fetch("/api/admin/agents")
      .then((r) => (r.ok ? r.json() : { agents: [] }))
      .then((d) => setAgents(d.agents ?? []))
      .catch(() => {});
  }, []);
  useEffect(load, [load]);

  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/admin/agents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed");
      load();
      return d;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (nameError) return;
    const d = await post({ action: "create", name, scopes: write ? ["read", "write"] : ["read"] });
    if (d?.token) {
      setCreated({ name: d.name, token: d.token });
      setName("");
      setTouched(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Bot className="h-5 w-5" />
          Connected agents
         <InfoHint text="AI apps with a token for this company only. In approval mode, the default, their changes wait in Drafted changes. In live mode they apply at once." /></CardTitle>
        <CardDescription>
          Server URL: <code className="text-xs">{appUrl}/api/mcp</code>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {created && (
          <div className="rounded-md border border-warning/40 bg-warning/5 p-3 text-sm space-y-2">
            <p>
              Token for <strong>{created.name}</strong>. Copy it now: it is not shown again.
            </p>
            <div className="flex gap-2">
              <code className="flex-1 break-all text-xs bg-muted p-2 rounded">{created.token}</code>
              <Button type="button" variant="outline" size="sm" onClick={() => navigator.clipboard.writeText(created.token)}>
                <Copy className="h-3.5 w-3.5" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Claude Code: <code>claude mcp add --transport http equity {appUrl}/api/mcp --header &quot;Authorization: Bearer &lt;token&gt;&quot;</code>
            </p>
            <Button type="button" variant="ghost" size="sm" onClick={() => setCreated(null)}>
              Done
            </Button>
          </div>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        {agents.length === 0 ? (
          <p className="text-sm text-muted-foreground">No apps connected.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="pb-2 font-medium">Name</th>
                <th className="pb-2 font-medium">Access</th>
                <th className="pb-2 font-medium">Mode</th>
                <th className="pb-2 font-medium">Last client</th>
                <th className="pb-2 font-medium">Last used</th>
                {isOwner && <th className="pb-2" />}
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => (
                <tr key={a.id} className={`border-t border-border/50 ${a.revoked_at ? "opacity-50" : ""}`}>
                  <td className="py-2 font-medium">
                    {a.name}
                    {a.revoked_at ? " (revoked)" : ""}
                  </td>
                  <td className="py-2">{a.scopes.join(" + ")}</td>
                  <td className="py-2">
                    <span className={`text-xs px-2 py-0.5 rounded-full ${a.mode === "live" ? "bg-warning/10 text-warning" : "bg-success/10 text-success"}`}>
                      {a.mode}
                    </span>
                  </td>
                  <td className="py-2 text-muted-foreground">{a.client_name ?? "-"}</td>
                  <td className="py-2 text-muted-foreground">{a.last_used_at ? formatDateTime(a.last_used_at, locale) : "never"}</td>
                  {isOwner && (
                    <td className="py-2 text-right space-x-2 whitespace-nowrap">
                      {!a.revoked_at && (
                        <>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              const to = a.mode === "live" ? "approval" : "live";
                              if (to === "live" && !confirm(`Let ${a.name} write without your approval?`)) return;
                              post({ action: "mode", id: a.id, mode: to });
                            }}
                          >
                            {a.mode === "live" ? "Require approval" : "Make live"}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            className="text-destructive"
                            onClick={() => confirm(`Revoke ${a.name}? It stops working at once.`) && post({ action: "revoke", id: a.id })}
                          >
                            Revoke
                          </Button>
                        </>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {isOwner && (
          <form onSubmit={create} className="flex flex-wrap items-start gap-2 pt-2 border-t border-border/50">
            <div className="w-64">
              <Input
                value={name}
                // Typed text becomes a valid name as you go ("Legal Agent" -> "legal-agent").
                onChange={(e) => setName(slugifyTokenName(e.target.value))}
                onBlur={() => {
                  setName((v) => v.replace(/-+$/, ""));
                  if (name) setTouched(true);
                }}
                maxLength={TOKEN_NAME_MAX}
                placeholder="agent name, e.g. legal-agent"
                aria-label="Agent name"
                aria-invalid={touched && !!nameError}
                aria-describedby="agent-name-help"
              />
              <p id="agent-name-help" className={`mt-1 text-xs ${touched && name && nameError ? "text-destructive" : "text-muted-foreground"}`}>
                {touched && name && nameError ? nameError : TOKEN_NAME_HINT}
              </p>
            </div>
            <label className="flex items-center gap-1.5 text-sm h-8">
              <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />
              can propose changes
            </label>
            <Button type="submit" size="sm" disabled={busy || !!nameError}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Create token"}
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
