"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Loader2, Webhook } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useBrand } from "@/components/company-brand";
import { formatDateTime } from "@/lib/date-only";
import { WEBHOOK_EVENTS } from "@/lib/webhooks/catalog";

interface EndpointRow {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  active: boolean;
  failure_count: number;
  created_at: string;
  disabled_at: string | null;
  disabled_reason: string | null;
}

interface DeliveryRow {
  id: string;
  endpoint_id: string;
  event_type: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  next_attempt_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  created_at: string;
}

const STATUS_STYLE: Record<DeliveryRow["status"], string> = {
  delivered: "bg-success/10 text-success",
  pending: "bg-warning/10 text-warning",
  failed: "bg-destructive/10 text-destructive",
};

/** Signed outbound webhooks. Owners and admins add, test, disable, rotate and retry. */
export function WebhooksPanel() {
  const { locale } = useBrand();
  const [endpoints, setEndpoints] = useState<EndpointRow[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<string[]>(WEBHOOK_EVENTS.map((e) => e.type));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ url: string; secret: string } | null>(null);

  const load = useCallback(() => {
    fetch("/api/admin/webhooks")
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error ?? d.message ?? "Could not load webhooks");
        setEndpoints(d.endpoints ?? []);
        setDeliveries(d.deliveries ?? []);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load webhooks"))
      .finally(() => setLoaded(true));
  }, []);
  useEffect(load, [load]);

  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await fetch("/api/admin/webhooks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? d.message ?? "Failed");
      return d;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
      return null;
    } finally {
      setBusy(false);
      load();
    }
  };

  const outcomeNotice = (o: { status: string; statusCode: number | null; error: string | null } | undefined) => {
    if (!o) return;
    if (o.status === "delivered") setNotice(`Delivered (HTTP ${o.statusCode}).`);
    else setNotice(`Not delivered: ${o.error ?? "failed"}.${o.status === "pending" ? " It will be retried." : ""}`);
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const d = await post({ action: "create", url: url.trim(), events, description: description.trim() || undefined });
    if (d?.secret) {
      setSecret({ url: d.endpoint.url, secret: d.secret });
      setUrl("");
      setDescription("");
    }
  };

  const urlOf = (id: string) => endpoints.find((x) => x.id === id)?.url ?? "deleted endpoint";

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Webhook className="h-5 w-5" />
            Webhooks
          </CardTitle>
          <CardDescription>
            We send a signed POST to your URL when something changes: drafts, grants, documents, members. Each request
            carries an <code className="text-xs">OpenCaptable-Signature</code> header. Check it with your secret before you
            trust the body. Failed deliveries are retried for about 15 hours.{" "}
            <a className="underline" href="https://github.com/themobilefirstco/opencaptable/blob/main/docs/webhooks.md" target="_blank" rel="noreferrer">
              Guide
            </a>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {secret && (
            <div className="rounded-md border border-warning/40 bg-warning/5 p-3 text-sm space-y-2">
              <p>
                Signing secret for <strong className="break-all">{secret.url}</strong>. Copy it now: it is not shown again.
              </p>
              <div className="flex gap-2">
                <code className="flex-1 break-all text-xs bg-muted p-2 rounded">{secret.secret}</code>
                <Button type="button" variant="outline" size="sm" aria-label="Copy secret" onClick={() => navigator.clipboard.writeText(secret.secret)}>
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
              <Button type="button" variant="ghost" size="sm" onClick={() => setSecret(null)}>
                Done
              </Button>
            </div>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
          {notice && <p className="text-sm text-muted-foreground">{notice}</p>}
          {!loaded ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : endpoints.length === 0 ? (
            <p className="text-sm text-muted-foreground">No webhook yet.</p>
          ) : (
            <ul className="space-y-3">
              {endpoints.map((w) => (
                <li key={w.id} className={`rounded-md border border-border/60 p-3 text-sm ${w.active ? "" : "opacity-70"}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium break-all">{w.url}</p>
                      {w.description && <p className="text-muted-foreground">{w.description}</p>}
                      <p className="text-xs text-muted-foreground mt-1">{w.events.join(", ")}</p>
                      {!w.active && (
                        <p className="text-xs text-destructive mt-1">
                          Disabled{w.disabled_reason ? `: ${w.disabled_reason}` : ""}
                          {w.disabled_at ? ` (${formatDateTime(w.disabled_at, locale)})` : ""}
                        </p>
                      )}
                      {w.active && w.failure_count > 0 && (
                        <p className="text-xs text-warning mt-1">{w.failure_count} failed attempts in a row</p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {w.active && (
                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={async () => outcomeNotice((await post({ action: "test", id: w.id }))?.outcome)}>
                          Send test event
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={async () => {
                          if (!confirm("Create a new secret? The current one stops working at once.")) return;
                          const d = await post({ action: "rotate", id: w.id });
                          if (d?.secret) setSecret({ url: w.url, secret: d.secret });
                        }}
                      >
                        Rotate secret
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        className={w.active ? "text-destructive" : ""}
                        onClick={() => post({ action: w.active ? "disable" : "enable", id: w.id })}
                      >
                        {w.active ? "Disable" : "Enable"}
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <form onSubmit={create} className="space-y-3 pt-3 border-t border-border/50">
            <p className="text-sm font-medium">Add a webhook</p>
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hooks/opencaptable" aria-label="Webhook URL" maxLength={2048} required />
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Description (optional)" aria-label="Description" maxLength={200} />
            <fieldset className="grid gap-1 sm:grid-cols-2">
              <legend className="text-xs text-muted-foreground mb-1">Events</legend>
              {WEBHOOK_EVENTS.map((ev) => (
                <label key={ev.type} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={events.includes(ev.type)}
                    onChange={(e) => setEvents((cur) => (e.target.checked ? [...cur, ev.type] : cur.filter((x) => x !== ev.type)))}
                  />
                  <code className="text-xs">{ev.type}</code>
                  <span className="text-muted-foreground text-xs">{ev.label}</span>
                </label>
              ))}
            </fieldset>
            <Button type="submit" size="sm" disabled={busy || !url.trim() || events.length === 0}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Add webhook"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recent deliveries</CardTitle>
          <CardDescription>The last 50 requests. Retry sends a failed one again now.</CardDescription>
        </CardHeader>
        <CardContent>
          {deliveries.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="pb-2 font-medium">When</th>
                    <th className="pb-2 font-medium">Event</th>
                    <th className="pb-2 font-medium">Endpoint</th>
                    <th className="pb-2 font-medium">Status</th>
                    <th className="pb-2 font-medium">Attempts</th>
                    <th className="pb-2 font-medium">Last answer</th>
                    <th className="pb-2" />
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => (
                    <tr key={d.id} className="border-t border-border/50 align-top">
                      <td className="py-2 whitespace-nowrap text-muted-foreground">{formatDateTime(d.created_at, locale)}</td>
                      <td className="py-2">
                        <code className="text-xs">{d.event_type}</code>
                      </td>
                      <td className="py-2 max-w-[16rem] truncate" title={urlOf(d.endpoint_id)}>
                        {urlOf(d.endpoint_id)}
                      </td>
                      <td className="py-2">
                        <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_STYLE[d.status]}`}>{d.status}</span>
                        {d.status === "pending" && d.next_attempt_at && d.attempts > 0 && (
                          <span className="block text-xs text-muted-foreground mt-1">next try {formatDateTime(d.next_attempt_at, locale)}</span>
                        )}
                      </td>
                      <td className="py-2">{d.attempts}</td>
                      <td className="py-2 text-muted-foreground">{d.last_status_code ? `HTTP ${d.last_status_code}` : d.last_error ?? "-"}</td>
                      <td className="py-2 text-right">
                        {d.status === "failed" && (
                          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={async () => outcomeNotice((await post({ action: "retry", deliveryId: d.id }))?.outcome)}>
                            Retry
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
