# Importing a shareholder register (Equify or any spreadsheet)

Admin → Register → **Import a register**. ADR-0007 step 3; code in `lib/register/import/`.

## What happens

1. **Check mapping.** The files (.xlsx or .csv, up to 5, 25 MB each) are parsed on the server.
   Nothing is stored. Each sheet gets a role (holders, classes, pools, movements, cap table to
   reconcile against) and each field gets a column. You can change any of them.
2. **Stage for review.** An encrypted copy of each file goes to the private
   `register-import-staging` bucket (AES-256-GCM, key derived per company from
   `SECRETS_ENCRYPTION_KEY`). Each spreadsheet row becomes one staged row, with its file, sheet
   and row number. Mappings you chose are saved and offered again for files with the same
   headers. A file already in a live batch (same SHA-256) is refused.
3. **Review.** The plan lists what publishing would create, and what is already in the register
   (same source id). It shows the register on the reconciliation date. It lists every problem
   with its rows, and nothing is published while one is open:

   | Problem | Your decision |
   |---|---|
   | Ambiguous account (same name as another holder in the file or the register) | New account, or the same as an existing one |
   | Unknown holder in a movement or the cap table | Pick the account it is |
   | Unknown or ambiguous instrument | Pick the instrument kind (or an existing class) |
   | Class code already in the register with another kind | Use the existing class |
   | Incomplete or invalid row, or a movement that would leave a holder negative on its date | Leave it out (then fix the file and import it again) |
   | Differences with the source's cap table, by holder, class and pool | Accept, with a reason |

4. **Publish.** `register_import_publish()` writes accounts, classes, pools, authorizations and
   every movement (each through `register_post`, which numbers it and checks every rule) in
   **one database transaction**. If one movement fails, nothing is written and the reason stays
   on the batch. A retry or a concurrent click gets the first result. Each operation keeps the
   source's number and its file, sheet and row in `source_document`. The original file is then
   kept as an admin-only `import_source` document, after its hash is checked against the
   staged one.
5. **Expiry.** After `staging_expires_at` (14 days), `purge_expired` removes the encrypted copy
   and empties the staged rows. The file/sheet/row references stay. A batch still staged then
   is abandoned. Published originals are documents and are not affected.

Importing the same history again from a new export adds nothing: accounts, classes,
authorizations and operations are matched by source id (`equify:holder:<id>`,
`equify:op:<id>`, and so on). Rows without an id get one derived from their content.

After publishing (and after any restore), **Verify document hashes** under Evidence re-hashes the
kept originals and every other document the register relies on.

No AI is used anywhere in this path, and no cell is logged.

## Layout: assumed, not verified

**No real Equify export was available when this was written.** The header names the importer
recognizes (`FIELDS` in `lib/register/import/layout.ts`) are assumptions: French and English
labels a register export plausibly uses. Matching is exact, after removing accents and
punctuation, never by substring. `VERIFIED_LAYOUTS` is empty on purpose.

`lib/register/import/synthetic-workbook.ts` builds a synthetic workbook in that assumed layout,
with fictional data. The tests use it. Sheets and columns:

| Sheet | Columns |
|---|---|
| Actionnaires | ID actionnaire, Type de personne, Prénom, Nom, Raison sociale, Forme juridique, SIREN, Date de naissance, Nationalité, Adresse, Email |
| Titres | Code, Libellé, Type de titre, Valeur nominale, Sous-jacent, Parité, Prix d'exercice, Date de création, Caractéristiques |
| Plans | ID autorisation, Plan, Code titre, Quantité autorisée, Date d'autorisation, Résolution, Disponible |
| Mouvements | ID mouvement, Numéro, Date, Type de mouvement, Cédant, Bénéficiaire, Titre, Quantité, Titre obtenu, Quantité obtenue, Parité, Nouvelle valeur nominale, Prix unitaire, Plan, Justificatif |
| Table de capitalisation | Actionnaire, Titre, Quantité |

Movement rows that share an ID are one operation (several holders, or both sides). Movement
types are read from whole words: souscription/émission → issuance, cession/transfert →
transfer, conversion, exercice, division/regroupement → split, annulation/rachat/caducité →
cancellation. Anything else needs a decision.

**To verify against a real export** (maintainers): note the sheet names and header rows only,
never the data. Compare them with `FIELDS`, then add aliases or a `VERIFIED_LAYOUTS` entry with
the date. If the layout differs a lot, a saved mapping is enough: map once in the UI, and the
mapping is reused for every file with the same headers.

## Running it on your own data

Do this on **your own machine** against a **local** Supabase. Do not use a shared or cloud
environment, and do not send the file anywhere else.

1. Follow the README's local setup (`supabase start`, `.env.local` from the printed keys,
   `pnpm dev`).
2. Set `SECRETS_ENCRYPTION_KEY` (`openssl rand -base64 32`) in `.env.local`. Staging refuses to
   run without it.
3. Sign in as the seed admin, then Admin → Register → Import a register. Add the export and
   click **Check mapping**. Fix any role or column the guess got wrong, then click **Stage for
   review**.
4. Decide every problem, and compare the preview with the source's own cap table. Publish only
   when they agree, or when you have written down why they differ.
5. Afterwards, `supabase db reset` deletes everything local.
