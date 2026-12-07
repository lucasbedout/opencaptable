#!/usr/bin/env bash
# Restore drill on the LOCAL Supabase stack: prove that a database dump plus a Storage backup bring
# back the register exactly. Fictional data only. See docs/recovery.md.
#
#   1. seed      acceptance scenario through the importer, evidence, a holder login; snapshot
#   2. back up   data-only dump of public + auth (supabase db dump) and every bucket object
#                (bin/storage-backup.mjs, with a SHA-256 per object)
#   3. lose it   delete every object from the buckets, reset the database (migrations only)
#   4. restore   load the dump, upload the objects (each re-hashed)
#   5. verify    same snapshot (numbers, balances, hashes, who reads what), every stored file intact,
#                the same import adds nothing, the next operation gets the next number
#
# It WIPES the local database. Run it with the local stack env loaded:
#   API_URL, ANON_KEY, SERVICE_ROLE_KEY, DB_URL   (`supabase status -o env`)
#   SUPABASE_WORKDIR   directory holding supabase/ (default: the repo root)
#   DRILL_DIR          where to keep the backup (default: a new temp directory)
set -euo pipefail
cd "$(dirname "$0")/.."

for v in API_URL ANON_KEY SERVICE_ROLE_KEY DB_URL; do
  [ -n "${!v:-}" ] || { echo "restore-drill: $v is not set (load \`supabase status -o env\`)" >&2; exit 2; }
done
case "$API_URL" in
  http://127.0.0.1:*|http://localhost:*) ;;
  *) echo "restore-drill: refusing to run against $API_URL (local stack only)" >&2; exit 2 ;;
esac
case "$DB_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "restore-drill: refusing to run against a non-local database" >&2; exit 2 ;;
esac

WORKDIR="${SUPABASE_WORKDIR:-$PWD}"
DIR="${DRILL_DIR:-$(mktemp -d)}"
mkdir -p "$DIR"
export DRILL_DIR="$DIR" NEXT_PUBLIC_SUPABASE_URL="$API_URL" SUPABASE_SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY"
step() { printf '\n== %s\n' "$1"; }

step "1. seed the scenario and take a snapshot"
DRILL_PHASE=seed pnpm exec vitest run --config vitest.recovery.config.ts

step "2. back up the database (data) and the buckets (files)"
supabase db dump --local --workdir "$WORKDIR" --data-only --use-copy --schema public,auth -f "$DIR/db.sql"
node bin/storage-backup.mjs backup "$DIR/storage"

step "3. lose everything: empty the buckets, reset the database to its migrations"
node -e '
  const { createClient } = require("@supabase/supabase-js");
  const m = require(process.argv[1]);
  const sb = createClient(process.env.API_URL, process.env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  (async () => {
    const by = {};
    for (const o of m.objects) (by[o.bucket] ??= []).push(o.path);
    for (const [b, paths] of Object.entries(by))
      for (let i = 0; i < paths.length; i += 100) {
        const { error } = await sb.storage.from(b).remove(paths.slice(i, i + 100));
        if (error) throw error;
      }
    console.log(JSON.stringify({ removed: m.objects.length }));
  })().catch((e) => { console.error(e.message); process.exit(1); });
' "$DIR/storage/manifest.json"
supabase db reset --local --no-seed --workdir "$WORKDIR"
sleep 3

step "4. restore the database, then the files"
psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$DIR/db.sql" >/dev/null
node bin/storage-backup.mjs restore "$DIR/storage"

step "5. verify"
DRILL_PHASE=verify pnpm exec vitest run --config vitest.recovery.config.ts
echo
echo "restore drill passed; backup kept in $DIR (fictional data, delete it when done)"
