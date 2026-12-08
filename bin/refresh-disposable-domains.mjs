#!/usr/bin/env node
// Refresh the vendored list of temporary inbox (disposable email) domains.
//
//   node bin/refresh-disposable-domains.mjs
//
// Source: https://github.com/disposable-email-domains/disposable-email-domains (CC0 1.0, public
// domain). Writes lib/disposable-email/domains.json (sorted, lower case, one entry per domain) and
// updates the source commit in lib/disposable-email/NOTICE.md. Domains we saw in abuse ourselves
// live in EXTRA_DOMAINS in lib/disposable-email.server.ts, not here, so a refresh never drops them.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REPO = "disposable-email-domains/disposable-email-domains";
const LIST_URL = `https://raw.githubusercontent.com/${REPO}/main/disposable_email_blocklist.conf`;
const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

const dir = new URL("../lib/disposable-email/", import.meta.url);
const res = await fetch(LIST_URL);
if (!res.ok) throw new Error(`Could not download the list: HTTP ${res.status}`);
const lines = (await res.text()).split("\n").map((l) => l.trim().toLowerCase());
const domains = [...new Set(lines.filter((l) => l && !l.startsWith("#")))].sort();
const bad = domains.filter((d) => !DOMAIN_RE.test(d));
if (bad.length) throw new Error(`Refusing the list: ${bad.length} entries are not domains (first: ${bad[0]})`);
if (domains.length < 1000) throw new Error(`Refusing the list: only ${domains.length} domains`);

let commit = "unknown";
const c = await fetch(`https://api.github.com/repos/${REPO}/commits/main`, { headers: { Accept: "application/vnd.github+json" } });
if (c.ok) commit = (await c.json()).sha ?? commit;

writeFileSync(new URL("domains.json", dir), JSON.stringify(domains) + "\n");
const noticePath = fileURLToPath(new URL("NOTICE.md", dir));
const notice = readFileSync(noticePath, "utf8")
  .replace(/^Commit: .*$/m, `Commit: ${commit}`)
  .replace(/^Refreshed: .*$/m, `Refreshed: ${new Date().toISOString().slice(0, 10)}`)
  .replace(/^Domains: .*$/m, `Domains: ${domains.length}`);
writeFileSync(noticePath, notice);
console.log(`${domains.length} domains written (source commit ${commit.slice(0, 7)})`);
