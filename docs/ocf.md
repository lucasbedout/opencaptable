# OCF import and export

Open Cap Table reads and writes the [Open Cap Format](https://github.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF)
(OCF) of the Open Cap Table Coalition, version **1.2.0**. OCF is how cap-table tools exchange data:
an OCF package is a manifest (`OCF_MANIFEST_FILE`) plus one JSON file per object list, usually zipped.

- **Export**: `/admin` → People & grants → **Export OCF** (owner or admin, with MFA), or
  `GET /api/admin/export/ocf`. Agents: the read tool `export_ocf` (MCP and REST). Every export is
  written to the audit log first; if that write fails, no file is sent.
- **Import**: `/onboarding/import` accepts a `.zip` package (or a lone manifest `.json` that lists no
  other file). Every grant becomes a **draft** in the approval inbox, exactly like a spreadsheet
  import. Nothing is written to the cap table until an admin applies the drafts.

## Files

| Where | What |
|---|---|
| `lib/ocf/export.ts` | Pure builder: rows in, OCF files out |
| `lib/ocf/export.server.ts` | Loads one company through `tenantDb`, zips, audits |
| `lib/ocf/package.ts` | Zip writer and package reader (size limits, md5 check, no path outside the zip) |
| `lib/ocf/import.ts` | OCF objects → import rows (`lib/import/columns.ts` `ImportRow`) |
| `lib/ocf/vesting.ts` | Vesting terms ↔ OCF vesting conditions |
| `lib/import/ocf.server.ts` | Staging, preview, drafts (reuses `checkRows` and `draftRows` of the spreadsheet import) |
| `app/api/admin/export/ocf/route.ts` | Export route |
| `lib/agent/tools-ocf.ts` | `export_ocf` agent tool |
| `lib/ocf/vendor/ocf-schemas-1.2.0.json` | The OCF 1.2.0 JSON schemas, verbatim, used by the tests |

Licence: the vendored schemas are copied unchanged from the OCF repository (tag `v1.2.0`, `schema/`).
Each keeps its `$comment` with the copyright notice and the URL of its original file, as the
*OCF Schema and Documentation License v1.0.1* requires. Copyright (c) 2024 Open Cap Table Coalition
(https://opencaptablecoalition.com). The hand-written types in `lib/ocf/types.ts` say the same.
Only the schemas reachable from the files Open Cap Table writes are included. They are not loaded at
runtime.

## Mapping

| Open Cap Table | OCF |
|---|---|
| Company (name, short name, country) | `Issuer` (`legal_name`, `dba`, `country_of_formation`) |
| Holder (name, email) | `Stakeholder` (`name.legal_name`, `contact_info.emails[]` BUSINESS, `stakeholder_type` INDIVIDUAL). Only holders with at least one grant. |
| BSPCE | `TX_EQUITY_COMPENSATION_ISSUANCE`, `compensation_type` OPTION, `option_grant_type` INTL |
| Stock option (SO) | `TX_EQUITY_COMPENSATION_ISSUANCE`, `compensation_type` OPTION |
| BSA | `TX_WARRANT_ISSUANCE`: `exercise_price`, `purchase_price` = subscription price × quantity (OCF wants the total paid), one ELECTIVE_AT_WILL exercise trigger converting into the same number of ordinary shares |
| Grant: shares, strike, grant date, plan / tranche | `quantity`, `exercise_price` (company currency), `date`, `custom_id` |
| Vesting start date | `TX_VESTING_START` on the grant's security |
| Vesting terms (cliff, length, yearly %) | `VestingTerms` with vesting conditions: start, relative cliff, monthly relative conditions (see below) |
| Exercise (exercised shares, date, price) | `TX_EQUITY_COMPENSATION_EXERCISE` / `TX_WARRANT_EXERCISE` + the `TX_STOCK_ISSUANCE` of the shares received (its `quantity` and `share_price`) |
| Lapse (forfeited at departure, exercise window expired) | `TX_EQUITY_COMPENSATION_CANCELLATION` / `TX_WARRANT_CANCELLATION` for the lapsed quantity |
| Cancelled grant (duplicate, never signed) | issuance + cancellation of the remaining quantity, with the cancel reason |
| ESOP pool | `StockPlan` "Employee equity pool", `initial_shares_reserved` |
| FMV per share (409A) | `Valuation` (409A) with its effective date |
| Share price | `StockClass.price_per_share` of one "Ordinary shares" class |
| Fully diluted shares, valuation | Comments on the manifest and the stock class (OCF has no field) |

Every object Open Cap Table writes carries a comment `opencaptable:{...}` with what OCF cannot hold
(BSPCE vs SO, signed vs promised, subscription price per BSA, termination date, the exact vesting
terms). On import that comment is used only for our own packages; for vesting it is used only when
it still matches the conditions in the file.

### Vesting

Open Cap Table vests nothing before the cliff, everything accrued at the cliff, then monthly; each
year's percentage accrues over its 12 months (`calculateVestedPercentage`). Export writes exactly
that curve: a start condition, a relative cliff (`portion` = what has accrued), then runs of
monthly relative conditions (`portion` 1/length, or year% / 1200 for a yearly table),
`allocation_type` CUMULATIVE_ROUND_DOWN.

Import computes the month-by-month curve of the conditions, derives cliff, length and yearly
percentages, and accepts them only if Open Cap Table's own math gives the same curve. Calendar
dates, vesting events, periods in days, quarterly steps, share quantities and branching conditions
are refused with a reason on the row: a schedule is never guessed.

A grant with no vesting terms and no company default recorded is exported **without**
`vesting_terms_id` and with the comment "Vesting not recorded in Open Cap Table." A package grant
without vesting terms is imported without terms (same as a spreadsheet row without vesting columns).

## Import rules

- Same checks as a spreadsheet import (`checkRows`): email, name, whole shares, type, dates, strike
  (or the company's strike tier), vesting terms, duplicates in the package and against the
  company's active grants, optional expected total (a mismatch blocks drafting unless confirmed).
- The rows are re-read from the staged package at the draft step; the browser never sends them.
- Plain OCF options (no `opencaptable:` comment) become stock options (SO) by default; the admin can
  choose BSPCE in the preview. Warrants become BSA.
- Prices in another currency than the company's are not converted: the row gets a problem.
- A grant cancelled in full is not drafted (listed as a warning).
- Listed as warnings, not drafted: exercises and lapses (record them on the grant after applying,
  `record_exercise`), departures, stock classes, stock plans (set `esop_pool_shares`), valuations
  (set the facts), financings, documents, stock legends, stakeholders without grants, and every other
  transaction type (stock issuances, convertibles, transfers, RSU / SAR awards...) with its count.
- A package for another issuer name than the company is flagged.
- Limits: 4 MB upload, 200 files, 20 MB unzipped, 500 grants per import (as for spreadsheets). An md5 that does not match the
  manifest is a warning (the file was edited after export).

## What does not map

- **Not in OCF**: strike price tiers, funding rounds (OCF `Financing` needs issuance ids we do not
  have), projection scenarios, pending exercises (exported as a comment only), signed documents and
  their links, grant verification, "promised" status (comment only).
- **Not recorded in Open Cap Table, required by OCF**: the formation date (the date the company was
  created in Open Cap Table is written and said so in the issuer comments) and, when missing, the
  country (`ZZ`, ISO for unknown). No stock classes, authorized shares or par value: one ordinary
  class with `initial_shares_authorized` "NOT APPLICABLE".
- **Not imported** (see above): exercises, lapses and departures are reported, not drafted, because
  an import only drafts new grants.
