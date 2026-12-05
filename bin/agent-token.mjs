#!/usr/bin/env node
// Create / list / revoke agent tokens for the MCP + agent API.
//
//   node --env-file=.env.local bin/agent-token.mjs create <name> [read|write ...]
//   node --env-file=.env.local bin/agent-token.mjs list
//   node --env-file=.env.local bin/agent-token.mjs revoke <name>
//   node --env-file=.env.local bin/agent-token.mjs mode <name> approval|live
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
const [cmd, name, ...rest] = process.argv.slice(2);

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
  const { error } = await db.from("agent_tokens").insert({ name, token_hash, scopes });
  if (error) {
    console.error(error.message);
    process.exit(1);
  }
  console.log(`Created token "${name}" with scopes [${scopes.join(", ")}] in approval mode. It will not be shown again:\n\n${token}\n`);
} else if (cmd === "list") {
  const { data, error } = await db.from("agent_tokens").select("name, scopes, mode, client_name, created_at, last_used_at, revoked_at").order("created_at");
  if (error) {
    console.error(error.message);
    process.exit(1);
  }
  console.table(data);
} else if (cmd === "revoke") {
  const { data, error } = await db.from("agent_tokens").update({ revoked_at: new Date().toISOString() }).eq("name", name).select("name");
  if (error || !data?.length) {
    console.error(error?.message ?? `No token named ${name}`);
    process.exit(1);
  }
  console.log(`Revoked ${name}.`);
} else if (cmd === "mode") {
  const mode = rest[0];
  if (mode !== "approval" && mode !== "live") {
    console.error("Usage: agent-token.mjs mode <name> approval|live");
    process.exit(1);
  }
  const { data, error } = await db.from("agent_tokens").update({ mode }).eq("name", name).select("name, mode");
  if (error || !data?.length) {
    console.error(error?.message ?? `No token named ${name}`);
    process.exit(1);
  }
  console.log(`${name} is now in ${mode} mode.`);
} else {
  console.error("Usage: agent-token.mjs create <name> [read] [write] | list | revoke <name> | mode <name> approval|live");
  process.exit(1);
}
