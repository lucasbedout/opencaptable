#!/usr/bin/env node
// Create / list / revoke agent tokens for the MCP + agent API.
//
//   node --env-file=.env.local bin/agent-token.mjs create <name> [read|write ...]
//   node --env-file=.env.local bin/agent-token.mjs list
//   node --env-file=.env.local bin/agent-token.mjs revoke <name>
//   node --env-file=.env.local bin/agent-token.mjs mode <name> approval|live
//
// Every token belongs to ONE company (ADR-0006). Self-host installs have one company and need no
// flag. With several companies, pass --company <company uuid> (owners can also manage tokens in
// /admin -> Company -> Connected agents).
//
// New tokens start in APPROVAL mode: their writes wait in /admin -> Drafted changes until an admin
// applies them. "live" lets a token's writes apply immediately; use it only for an agent you trust.
//
// Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the environment.
// The plaintext token is printed ONCE; only its sha256 is stored.
import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (use --env-file=.env.local).");
  process.exit(1);
}
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const argv = process.argv.slice(2);
const flag = argv.indexOf("--company");
let companyId = flag >= 0 ? argv.splice(flag, 2)[1] : null;
const [cmd, name, ...rest] = argv;

if (!companyId) {
  const { data, error } = await db.from("companies").select("id, name").order("created_at").limit(2);
  if (error) {
    console.error(error.message);
    process.exit(1);
  }
  if (data.length !== 1) {
    console.error(data.length ? "Several companies: pass --company <id>." : "No company yet: sign in once first.");
    process.exit(1);
  }
  companyId = data[0].id;
} else if (!/^[0-9a-f-]{36}$/i.test(companyId)) {
  console.error("--company takes a company uuid.");
  process.exit(1);
}

/** Token events go to the company's audit log (agent_tokens has no audit trigger; the hash is never logged). */
async function audit(tokenId, action, before, after, reason) {
  const { error } = await db.from("equity_audit_log").insert({
    company_id: companyId,
    actor: "cli",
    action,
    entity: "agent_tokens",
    entity_id: tokenId,
    before,
    after,
    reason,
    via: "cli",
  });
  if (error) console.error("Audit entry not written:", error.message);
}

if (cmd === "create") {
  if (!name || !/^[a-z0-9][a-z0-9-]{1,40}$/.test(name)) {
    console.error("Name must be lowercase letters, digits, dashes (e.g. legal-agent).");
    process.exit(1);
  }
  const scopes = rest.length ? rest : ["read"];
  if (!scopes.every((s) => s === "read" || s === "write")) {
    console.error("Scopes: read, write");
    process.exit(1);
  }
  if (scopes.includes("write") && !scopes.includes("read")) scopes.push("read");
  const token = "eqa_" + randomBytes(32).toString("base64url");
  const token_hash = createHash("sha256").update(token).digest("hex");
  const { data: created, error } = await db
    .from("agent_tokens")
    .insert({ company_id: companyId, name, token_hash, scopes, created_by: "cli" })
    .select("id")
    .single();
  if (error) {
    console.error(error.message);
    process.exit(1);
  }
  await audit(created.id, "INSERT", null, { name, scopes, mode: "approval" }, `Created agent token ${name}`);
  console.log(`Created token "${name}" with scopes [${scopes.join(", ")}] in approval mode. It will not be shown again:\n\n${token}\n`);
} else if (cmd === "list") {
  const { data, error } = await db.from("agent_tokens").select("name, scopes, mode, client_name, created_at, last_used_at, revoked_at").eq("company_id", companyId).order("created_at");
  if (error) {
    console.error(error.message);
    process.exit(1);
  }
  console.table(data);
} else if (cmd === "revoke") {
  const revokedAt = new Date().toISOString();
  const { data, error } = await db.from("agent_tokens").update({ revoked_at: revokedAt }).eq("company_id", companyId).eq("name", name).is("revoked_at", null).select("id, name");
  if (error || !data?.length) {
    console.error(error?.message ?? `No active token named ${name}`);
    process.exit(1);
  }
  await audit(data[0].id, "UPDATE", { name, revoked_at: null }, { name, revoked_at: revokedAt }, `Revoked agent token ${name}`);
  console.log(`Revoked ${name}.`);
} else if (cmd === "mode") {
  const mode = rest[0];
  if (mode !== "approval" && mode !== "live") {
    console.error("Usage: agent-token.mjs mode <name> approval|live");
    process.exit(1);
  }
  const { data: prev } = await db.from("agent_tokens").select("mode").eq("company_id", companyId).eq("name", name).maybeSingle();
  const { data, error } = await db.from("agent_tokens").update({ mode }).eq("company_id", companyId).eq("name", name).select("id, name, mode");
  if (error || !data?.length) {
    console.error(error?.message ?? `No token named ${name}`);
    process.exit(1);
  }
  if (prev?.mode !== mode) await audit(data[0].id, "UPDATE", { name, mode: prev?.mode ?? null }, { name, mode }, `Set agent token ${name} to ${mode} mode`);
  console.log(`${name} is now in ${mode} mode.`);
} else {
  console.error("Usage: agent-token.mjs create <name> [read] [write] | list | revoke <name> | mode <name> approval|live");
  process.exit(1);
}
