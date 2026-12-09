"use client";

import { InfoHint } from "@/components/ui/info-hint";
import { useCallback, useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { llmKeyProblem } from "@/lib/llm-key-format";

interface KeyState {
  provider: "anthropic" | "openai" | "gateway" | null;
  hint: string | null;
  usage: { documents: number; pages: number };
  limits: { documents: number; pages: number };
  canManage: boolean;
}

/** Which model reads PDF grant letters: the free default, or the company's own key (owner). */
export function LlmKeyCard() {
  const [state, setState] = useState<KeyState | null>(null);
  const [provider, setProvider] = useState<"anthropic" | "openai" | "gateway">("anthropic");
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    fetch("/api/admin/llm-key")
      .then((r) => (r.ok ? r.json() : null))
      .then(setState)
      .catch(() => {});
  }, []);
  useEffect(load, [load]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = llmKeyProblem(provider, apiKey);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    const r = await fetch("/api/admin/llm-key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider, apiKey }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setError(d.error ?? "Could not save");
    setApiKey("");
    load();
  };
  const remove = async () => {
    if (!confirm("Remove the company key and go back to the free default?")) return;
    const r = await fetch("/api/admin/llm-key", { method: "DELETE" });
    if (!r.ok) setError((await r.json().catch(() => ({}))).error ?? "Could not remove the key");
    load();
  };

  if (!state) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="h-5 w-5" />
          Reading grant letters
         <InfoHint text="PDF grant letters are read by an AI model during an import." /></CardTitle>
        <CardDescription>
          Free default: {state.usage.documents} of {state.limits.documents} documents and {state.usage.pages} of {state.limits.pages} pages used this month.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>
          {state.provider ? (
            <>
              Using the company&apos;s own {state.provider === "gateway" ? "Vercel AI Gateway" : state.provider === "anthropic" ? "Anthropic" : "OpenAI"} key{" "}
              <code>{state.hint}</code> (no monthly cap).
            </>
          ) : (
            "Using the free default model."
          )}
        </p>
        {state.canManage && (
          <form onSubmit={save} className="flex flex-wrap items-center gap-2">
            <select value={provider} onChange={(e) => setProvider(e.target.value as typeof provider)} className="h-9 rounded-md border bg-background px-2" aria-label="Provider">
              <option value="anthropic">Anthropic</option>
              <option value="openai">OpenAI</option>
              <option value="gateway">Vercel AI Gateway</option>
            </select>
            <Input type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={provider === "anthropic" ? "sk-ant-... (stored encrypted, never shown again)" : provider === "openai" ? "sk-... (stored encrypted, never shown again)" : "vck_... (stored encrypted, never shown again)"} className="w-80" aria-label="API key" />
            <Button type="submit" size="sm" disabled={busy || apiKey.trim() === ""}>
              Save key
            </Button>
            {state.provider && (
              <Button type="button" variant="ghost" size="sm" onClick={remove}>
                Remove
              </Button>
            )}
          </form>
        )}
        {error && <p className="text-destructive">{error}</p>}
      </CardContent>
    </Card>
  );
}
