import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkWebhookUrl, isBlockedAddress, resolveSafe, safeLookup, WebhookUrlError, type Resolver } from "./ssrf.server";
import { postWebhook } from "./send.server";
import { buildRequest } from "./deliver.server";
import { verifySignature, SIGNATURE_HEADER } from "./signing";

describe("isBlockedAddress", () => {
  const blocked = [
    "10.0.0.1",
    "10.255.255.255",
    "172.16.0.1",
    "172.31.255.254",
    "192.168.1.1",
    "127.0.0.1",
    "127.10.0.3",
    "169.254.169.254", // cloud metadata
    "169.254.0.1",
    "0.0.0.0",
    "100.100.100.200", // Alibaba metadata (CGNAT range)
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fc00::1",
    "fd00:ec2::254", // AWS IMDS over IPv6
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:a00:1",
    "[::1]",
    "not-an-ip",
  ];
  for (const ip of blocked) it(`blocks ${ip}`, () => expect(isBlockedAddress(ip)).toBe(true));
  for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "172.15.255.255", "192.169.0.1", "2606:4700:4700::1111"])
    it(`allows public ${ip}`, () => expect(isBlockedAddress(ip)).toBe(false));
});

describe("checkWebhookUrl", () => {
  it("hosted: https public host ok", () => expect(checkWebhookUrl("https://hooks.example.com/x", true).hostname).toBe("hooks.example.com"));
  it("hosted: refuses http, even localhost", () => {
    expect(() => checkWebhookUrl("http://hooks.example.com/x", true)).toThrow(WebhookUrlError);
    expect(() => checkWebhookUrl("http://localhost:3000/x", true)).toThrow(WebhookUrlError);
  });
  it("hosted: refuses private IP literals and metadata hosts", () => {
    for (const u of [
      "https://10.1.2.3/x",
      "https://127.0.0.1/x",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/x",
      "https://[fd00:ec2::254]/x",
      "https://localhost/x",
      "https://metadata.google.internal/x",
      "https://foo.localhost/x",
      "https://service.internal/x",
    ])
      expect(() => checkWebhookUrl(u, true), u).toThrow(WebhookUrlError);
  });
  it("refuses other schemes, credentials and junk", () => {
    for (const u of ["ftp://example.com", "file:///etc/passwd", "javascript:alert(1)", "https://user:pw@example.com", "nope", "", 42])
      expect(() => checkWebhookUrl(u, false)).toThrow(WebhookUrlError);
  });
  it("self-host: http allowed for localhost only", () => {
    expect(checkWebhookUrl("http://localhost:3000/hook", false).port).toBe("3000");
    expect(checkWebhookUrl("http://127.0.0.1:3000/hook", false).hostname).toBe("127.0.0.1");
    expect(() => checkWebhookUrl("http://intranet.example.com/hook", false)).toThrow(WebhookUrlError);
  });
});

describe("resolveSafe", () => {
  const answer = (...ips: string[]): Resolver => async () => ips.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  it("hosted: refuses a name with any private answer", async () => {
    await expect(resolveSafe("evil.example.com", true, answer("93.184.216.34", "10.0.0.5"))).rejects.toThrow(WebhookUrlError);
    await expect(resolveSafe("evil.example.com", true, answer("::1"))).rejects.toThrow(WebhookUrlError);
  });
  it("hosted: accepts public answers", async () => {
    expect(await resolveSafe("ok.example.com", true, answer("93.184.216.34"))).toHaveLength(1);
  });
  it("self-host: private answers are allowed", async () => {
    expect(await resolveSafe("intranet", false, answer("10.0.0.5"))).toHaveLength(1);
  });
  it("refuses a name that does not resolve", async () => {
    await expect(resolveSafe("nothing.example.com", true, answer())).rejects.toThrow(WebhookUrlError);
  });
});

describe("DNS rebinding: the address is checked at send time, inside the socket lookup", () => {
  it("public at registration, private at send: refused, no connection made", async () => {
    let calls = 0;
    // First answer (registration) is public; every later answer (send time) points at the metadata IP.
    const rebinding: Resolver = async () => [{ address: calls++ === 0 ? "93.184.216.34" : "169.254.169.254", family: 4 }];
    await expect(resolveSafe("rebind.example.com", true, rebinding)).resolves.toHaveLength(1);
    const r = await postWebhook("https://rebind.example.com/hook", "{}", {}, { hosted: true, resolver: rebinding, timeoutMs: 2000 });
    expect(r.ok).toBe(false);
    expect(r.status).toBeNull();
    expect(r.error).toMatch(/private, loopback or link-local/);
    expect(calls).toBeGreaterThanOrEqual(2);
  });
  it("safeLookup answers both call shapes with the checked address", async () => {
    const resolver: Resolver = async () => [{ address: "93.184.216.34", family: 4 }];
    const single = await new Promise((res) => safeLookup(true, resolver)("x.example.com", {}, (e, a, f) => res([e, a, f])));
    expect(single).toEqual([null, "93.184.216.34", 4]);
    const all = await new Promise((res) => safeLookup(true, resolver)("x.example.com", { all: true }, (e, a) => res([e, a])));
    expect(all).toEqual([null, [{ address: "93.184.216.34", family: 4 }]]);
  });
});

describe("postWebhook against a local receiver", () => {
  let server: http.Server;
  let port = 0;
  const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];
  let reply = 200;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received.push({ headers: req.headers, body });
        if (reply === 302) res.writeHead(302, { Location: "http://169.254.169.254/" });
        else res.writeHead(reply);
        res.end("ok");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("self-host: delivers a signed body the receiver can verify", async () => {
    const secret = "whsec_local";
    const now = new Date();
    const req = buildRequest({ id: "evt_x", type: "grant.created", data: { summary: "Grant of 10 SO created" } }, secret, "grant.created", "d-1", now);
    const r = await postWebhook(`http://127.0.0.1:${port}/hook`, req.body, req.headers, { hosted: false });
    expect(r).toEqual({ ok: true, status: 200, error: null });
    const got = received.at(-1)!;
    expect(got.headers["opencaptable-event"]).toBe("grant.created");
    expect(got.headers["opencaptable-delivery"]).toBe("d-1");
    expect(verifySignature(secret, String(got.headers[SIGNATURE_HEADER.toLowerCase()]), got.body)).toBe(true);
  });
  it("hosted: the same loopback receiver is refused before any request", async () => {
    const before = received.length;
    const r = await postWebhook(`http://127.0.0.1:${port}/hook`, "{}", {}, { hosted: true });
    expect(r.ok).toBe(false);
    expect(received.length).toBe(before);
  });
  it("a non-2xx answer is a failure; a redirect is not followed", async () => {
    reply = 500;
    expect(await postWebhook(`http://127.0.0.1:${port}/hook`, "{}", {}, { hosted: false })).toMatchObject({ ok: false, status: 500 });
    reply = 302;
    const before = received.length;
    expect(await postWebhook(`http://127.0.0.1:${port}/hook`, "{}", {}, { hosted: false })).toMatchObject({ ok: false, status: 302 });
    expect(received.length).toBe(before + 1);
    reply = 200;
  });
  it("times out a receiver that never answers", async () => {
    const slow = http.createServer(() => {});
    await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
    const p = (slow.address() as AddressInfo).port;
    vi.useRealTimers();
    const r = await postWebhook(`http://127.0.0.1:${p}/`, "{}", {}, { hosted: false, timeoutMs: 200 });
    slow.closeAllConnections();
    await new Promise<void>((res) => slow.close(() => res()));
    expect(r).toMatchObject({ ok: false, status: null });
    expect(r.error).toMatch(/Timed out/);
  });
});
