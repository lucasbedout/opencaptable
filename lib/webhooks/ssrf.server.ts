import "server-only";
import { BlockList, isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";

// Server-side request forgery guard for webhook URLs.
//
// Hosted mode (HOSTED_MODE=true): https only; the host must not be, or resolve to, a private,
// loopback, link-local, carrier-grade NAT, multicast or reserved address, nor a cloud metadata
// host. The check runs again at send time INSIDE the socket's DNS lookup (safeLookup), so the
// address that was checked is the address we connect to: a DNS answer that changes between
// registration and delivery (rebinding) is refused.
// Self-host: https, or http to localhost for local testing. Private addresses are allowed: a
// self-hosted install may legitimately post to its own network.

// Two lists: Node's BlockList matches an IPv4 address against IPv4-mapped IPv6 rules too, so one
// shared list with ::ffff:0:0/96 would block every IPv4 address.
const BLOCKED_V4 = new BlockList();
const BLOCKED_V6 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT (also Alibaba metadata 100.100.100.200)
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, AWS/GCP/Azure metadata 169.254.169.254
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const)
  BLOCKED_V4.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96], // NAT64
  ["fc00::", 7], // unique local (also AWS IMDS fd00:ec2::254)
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const)
  BLOCKED_V6.addSubnet(net, prefix, "ipv6");

const BLOCKED_HOSTS = new Set(["localhost", "metadata", "metadata.google.internal", "instance-data", "instance-data.ec2.internal"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export class WebhookUrlError extends Error {}

/** True when this IP literal must never be called from the hosted service. */
export function isBlockedAddress(ip: string): boolean {
  let addr = ip.trim().replace(/^\[|\]$/g, "").toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
  if (mapped) addr = mapped[1];
  const family = isIP(addr);
  if (family === 4) return BLOCKED_V4.check(addr, "ipv4");
  // Any other IPv4-mapped form (::ffff:a00:1): refuse rather than decode.
  if (family === 6) return /^::ffff:/.test(addr) || BLOCKED_V6.check(addr, "ipv6");
  return true; // not an IP: refuse
}

function isBlockedHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return BLOCKED_HOSTS.has(h) || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local");
}

/**
 * Checks a URL an admin registers, and again before every send. Returns the parsed URL or throws
 * WebhookUrlError with a message for the admin. Does not resolve DNS (see resolveSafe).
 */
export function checkWebhookUrl(raw: unknown, hosted: boolean): URL {
  if (typeof raw !== "string" || raw.trim().length === 0) throw new WebhookUrlError("Enter the URL that receives the events.");
  if (raw.length > 2048) throw new WebhookUrlError("The URL is too long (2048 characters at most).");
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new WebhookUrlError("That is not a valid URL.");
  }
  if (url.username || url.password) throw new WebhookUrlError("The URL cannot contain a user name or password.");
  const host = url.hostname.toLowerCase();
  if (url.protocol === "http:") {
    if (hosted || !LOCAL_HOSTS.has(host)) throw new WebhookUrlError("Use an https:// URL.");
    return url;
  }
  if (url.protocol !== "https:") throw new WebhookUrlError("Use an https:// URL.");
  if (hosted) {
    if (isBlockedHostname(host)) throw new WebhookUrlError("This host is not allowed.");
    const literal = host.replace(/^\[|\]$/g, "");
    if (isIP(literal) && isBlockedAddress(literal)) throw new WebhookUrlError("Private, loopback and link-local addresses are not allowed.");
  }
  return url;
}

export type Resolver = (hostname: string) => Promise<LookupAddress[]>;
export const systemResolver: Resolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

/**
 * Every address of `hostname`, refused (WebhookUrlError) when any of them is blocked in hosted
 * mode. Checking all of them stops a name that mixes a public and a private answer.
 */
export async function resolveSafe(hostname: string, hosted: boolean, resolver: Resolver = systemResolver): Promise<LookupAddress[]> {
  const literal = hostname.replace(/^\[|\]$/g, "");
  const family = isIP(literal);
  const addrs = family ? [{ address: literal, family }] : await resolver(literal);
  if (!addrs.length) throw new WebhookUrlError(`${hostname} does not resolve.`);
  if (hosted && addrs.some((a) => isBlockedAddress(a.address)))
    throw new WebhookUrlError(`${hostname} resolves to a private, loopback or link-local address.`);
  return addrs;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/**
 * A `lookup` for http(s).request: resolves, checks, and hands the checked address to the socket.
 * Supports both call shapes Node uses (single address, or `all: true` with autoSelectFamily).
 */
export function safeLookup(hosted: boolean, resolver: Resolver = systemResolver) {
  return (hostname: string, options: unknown, callback: LookupCallback) => {
    const all = typeof options === "object" && options !== null && (options as { all?: boolean }).all === true;
    resolveSafe(hostname, hosted, resolver).then(
      (addrs) => (all ? callback(null, addrs) : callback(null, addrs[0].address, addrs[0].family)),
      (e: Error) => callback(Object.assign(e, { code: "EWEBHOOKBLOCKED" }) as NodeJS.ErrnoException, "", 0)
    );
  };
}
