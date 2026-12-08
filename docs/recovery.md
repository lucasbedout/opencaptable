# Backup and restore

The shareholder register is the company's legal record: losing it, or restoring it
inconsistently, is not acceptable. A complete backup has **two parts**:

| Part | What | Where it comes from |
|---|---|---|
| Database | accounts, classes, pools, operations and lines, counters (the next operation number), evidence links, valuations, import batches, documents' rows and hashes, memberships, logins and MFA factors (`auth`) | Supabase daily backups or point-in-time recovery, or `supabase db dump` |
| Files | signed originals, evidence, kept import originals (`equity-documents`), encrypted import staging (`register-import-staging`) | **Not in Supabase's database backups.** `bin/storage-backup.mjs` |

A restore needs both. If you restore only the database, every document row points at a missing
file. **Verify document hashes** (Admin → Register → Evidence) and the drill below both report
this.

## Back up

```bash
# 1. Database: schema comes from the migrations; data from a dump.
supabase db dump --linked --data-only --use-copy --schema public,auth -f backup/db.sql
# 2. Files, with a SHA-256 per object in backup/storage/manifest.json
NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node bin/storage-backup.mjs backup backup/storage
```

The backup holds personal data and signed originals **in clear**:
- Encrypt it before it leaves the machine (for example `age` or `gpg`).
- Store it in the same region as the project (see docs/privacy.md, "Personal data in the
  register").
- Give it the same access as the production project.
- Keep it no longer than the retention policy allows.

Staging copies in the backup are already encrypted with `SECRETS_ENCRYPTION_KEY`. Keep that key
apart from the backup.

Supabase's own backups cover the database only. If the project uses point-in-time recovery, run
the file backup at least as often as the recovery point you rely on.

## Restore

1. Create the project, or reset a local stack, with the migrations only. Do not load the seed.
2. Load the data:
   `psql "$DB_URL" -v ON_ERROR_STOP=1 -f backup/db.sql`
   - The dump starts with `SET session_replication_role = replica`. Triggers and foreign-key
     checks are off while it loads, so the append-only and audit triggers do not fire again.
     The circular foreign keys pg_dump warns about load correctly.
   - Rows come back exactly as they were: ids, operation numbers, counters, audit log.
3. Load the files: `node bin/storage-backup.mjs restore backup/storage`. Each object is checked
   against the manifest before upload, then downloaded and hashed again. The script exits
   non-zero on any mismatch.
4. Admin → Register → Evidence → **Verify document hashes**. Every document the register relies
   on is hashed again and compared with the hash recorded when it was stored.
5. Check the cap table on a few dates against your last report export.

Permissions need no separate step. RLS policies and grants come from the migrations.
Memberships, holder-to-login links and MFA factors come from the dump. People sign in with the
same password and authenticator as before.

## Restore drill (local, fictional data)

`bin/restore-drill.sh` proves the procedure on the local stack. **It wipes the local database.**

```bash
supabase start
eval "$(supabase status -o env)"   # API_URL, ANON_KEY, SERVICE_ROLE_KEY, DB_URL
bin/restore-drill.sh
```

What the drill does:

1. Imports the synthetic payload (`synthetic-payload.ts`, the acceptance scenario):
   - 100 ordinary shares to one holder, then a 2:1 split (200 ordinary);
   - 1 BSA AIR to the other holder, converted into 30 shares of a second class;
   - a pool of 20 BSPCE: 230 issued, 250 fully diluted.

   It also links a signed original as evidence. It creates its own fictional logins (an owner and
   a holder linked to an account), so the seed personas keep their memberships. It checks each
   holder before and after each event, then writes a snapshot.
2. Dumps the database and backs up every bucket object.
3. Deletes every object, then resets the database to its migrations.
4. Restores the database, then the files.
5. Checks:
   - The snapshot is identical: operation numbers, every balance before and after each
     operation, totals and pools, the counters, every document's recorded and stored hash,
     evidence links, and how many rows the holder, the admin and another company's admin can
     read.
   - `verifyEvidence()` finds every file intact.
   - The same export file is refused, and a fresh export of the same history adds nothing.
   - The next operation gets number 5.

Last run (fictional data, local stack, 2026-12-07): every check passed. Then the whole isolation
suite (`pnpm test:isolation`) ran against the restored stack and passed, except the AI-cap test,
which needs an AI gateway key: RLS, MFA, holder scoping and storage rules all behaved as before
the restore.
