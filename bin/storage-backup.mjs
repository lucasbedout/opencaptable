#!/usr/bin/env node
// Back up and restore the private Storage buckets, with a SHA-256 for every object.
//
// Supabase's database backups (daily or point-in-time) do not contain Storage files: signed
// originals, evidence and kept import files live in buckets. Back them up next to the database
// dump, and restore both. See docs/recovery.md.
//
//   node bin/storage-backup.mjs backup  <dir> [bucket...]   download every object + manifest.json
//   node bin/storage-backup.mjs restore <dir>               upload them back, then re-hash each one
//   node bin/storage-backup.mjs verify  <dir>               re-hash what the buckets hold now
//
// Needs NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL / API_URL) and SUPABASE_SERVICE_ROLE_KEY (or
// SERVICE_ROLE_KEY) in the environment. The backup holds personal data and signed originals in
// clear: keep it encrypted at rest, with the same access rules as the production project.
// Prints counts and paths' hashes only, never file contents.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");

const DEFAULT_BUCKETS = ["equity-documents", "register-import-staging"];
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || process.env.API_URL || "").trim();
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SERVICE_ROLE_KEY || "").trim();
const [cmd, dir, ...buckets] = process.argv.slice(2);
if (!["backup", "restore", "verify"].includes(cmd) || !dir || !url || !key) {
  console.error("usage: storage-backup.mjs backup|restore|verify <dir> [bucket...]  (needs the Supabase URL and service-role key in env)");
  process.exit(2);
}
const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const sha = (b) => createHash("sha256").update(b).digest("hex");
// Object paths are "<company id>/<folder>/<uuid>/<file name>": keep them as they are, refuse "..".
const safe = (p) => {
  if (p.split("/").some((s) => s === ".." || s === "")) throw new Error(`unsafe object path in manifest`);
  return p;
};

async function listAll(bucket, prefix = "") {
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await sb.storage.from(bucket).list(prefix, { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error(`${bucket}: list failed: ${error.message}`);
    for (const e of data) {
      const path = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.id === null) out.push(...(await listAll(bucket, path))); // a folder
      else out.push({ path, contentType: e.metadata?.mimetype ?? "application/octet-stream" });
    }
    if (data.length < 1000) return out;
  }
}

async function bytesOf(bucket, path) {
  const { data, error } = await sb.storage.from(bucket).download(path);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

async function backup() {
  const list = buckets.length ? buckets : DEFAULT_BUCKETS;
  const manifest = { created_at: new Date().toISOString(), objects: [] };
  for (const bucket of list) {
    for (const o of await listAll(bucket)) {
      const b = await bytesOf(bucket, o.path);
      if (!b) throw new Error(`${bucket}: could not download an object`);
      const file = join(dir, "objects", bucket, safe(o.path));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, b);
      manifest.objects.push({ bucket, path: o.path, size: b.byteLength, sha256: sha(b), content_type: o.contentType });
    }
  }
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify({ backed_up: manifest.objects.length, buckets: list }));
}

const readManifest = () => JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));

async function restore() {
  const { objects } = readManifest();
  let restored = 0;
  for (const o of objects) {
    const b = new Uint8Array(readFileSync(join(dir, "objects", o.bucket, safe(o.path))));
    if (sha(b) !== o.sha256) throw new Error(`backup file does not match its manifest hash (${o.bucket})`);
    const { error } = await sb.storage.from(o.bucket).upload(o.path, b, { contentType: o.content_type, upsert: true });
    if (error) throw new Error(`${o.bucket}: upload failed: ${error.message}`);
    restored += 1;
  }
  const v = await check(objects);
  console.log(JSON.stringify({ restored, ...v }));
  if (v.mismatched.length) process.exit(1);
}

async function check(objects) {
  const mismatched = [];
  for (const o of objects) {
    const b = await bytesOf(o.bucket, o.path);
    const actual = b ? sha(b) : null;
    if (actual !== o.sha256) mismatched.push({ bucket: o.bucket, sha256: o.sha256, actual });
  }
  return { checked: objects.length, mismatched };
}

if (cmd === "backup") await backup();
else if (cmd === "restore") await restore();
else {
  const v = await check(readManifest().objects);
  console.log(JSON.stringify(v));
  if (v.mismatched.length) process.exit(1);
}
