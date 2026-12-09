// Staged rows + the admin's decisions + the register as it is -> what publishing would write, the
// problems still open, and the register it would produce compared with the source's own cap table.
// Pure: the check, the review and the publish step all call buildPlan, so what an admin reviews is
// what gets written. The register's rules are checked here, in memory, once for the whole import
// (validatePostings, lib/register/validate.ts): the database only numbers and inserts.
//
// Records created by the import are referred to by "@a:", "@c:", "@p:" and "@o:" refs (account,
// class, pool, operation) until publishing gives them ids; existing records by their id.
//
// Re-import (decision 4 of the encryption review): a record whose source id is already in the
// register is compared with it. Identical: "already", nothing written. Different: a CONFLICT with the
// field-level difference; the admin keeps the register as it is, or records the new values (a
// correction operation, a corrected authorization, an updated account), with a reason.
import { INSTRUMENT_CATEGORY, INSTRUMENT_KINDS, normalizeLabel, type InstrumentKind } from "@/lib/instruments";
import { AccountInput, ClassInput, issuesText } from "../setup";
import { applyRatio, capTable, type CapTable, type LedgerClass, type LedgerData, type OperationKind, type Rounding } from "../ledger";
import { validatePostings, type PostingInput, type ValidatedPosting } from "../validate";
import { gcd, type StagedRow } from "./normalize";

export type Resolution =
  | { action: "create" }
  | { action: "use"; id: string }
  | { action: "kind"; kind: InstrumentKind }
  | { action: "exclude" }
  | { action: "accept"; reason: string }
  | { action: "keep" }
  | { action: "correct"; reason: string };

export interface RowRef {
  file: number;
  sheet: string;
  row: number;
}

export type ProblemKind =
  | "invalid_row"
  | "duplicate_source"
  | "ambiguous_account"
  | "unknown_holder"
  | "unknown_instrument"
  | "class_conflict"
  | "unknown_class"
  | "unknown_pool"
  | "incomplete_movement"
  | "negative_balance"
  | "pool_over_granted"
  | "terms_mismatch"
  | "conflict"
  | "differences";

export interface FieldDifference {
  field: string;
  register: string | number | null;
  file: string | number | null;
}

export interface Problem {
  /** Stable key: a decision is stored against it. */
  key: string;
  kind: ProblemKind;
  message: string;
  rows: RowRef[];
  blocking: boolean;
  /** What the admin may decide. */
  options: Resolution["action"][];
  /** For "use": the records it may point at. For "kind": the kinds. */
  candidates?: { id: string; label: string }[];
  /** For a conflict: what differs between the register and the file (decrypted, for the admin). */
  differences?: FieldDifference[];
  resolution?: Resolution;
}

export interface Notice {
  message: string;
  rows: RowRef[];
}

export interface ExistingAccount {
  id: string;
  display_name: string;
  source_id: string | null;
  archived_at: string | null;
  kind?: "individual" | "legal_entity";
  first_name?: string | null;
  last_name?: string | null;
  birth_date?: string | null;
  birth_place?: string | null;
  nationality?: string | null;
  legal_name?: string | null;
  legal_form?: string | null;
  registration_number?: string | null;
  representative?: string | null;
  address?: string | null;
  email?: string | null;
}

export interface ExistingRegister {
  accounts: ExistingAccount[];
  classes: (LedgerClass & { source_id: string | null; exercise_price?: number | null; expires_on?: string | null })[];
  pools: { id: string; name: string; security_class_id: string; source_id: string | null; returns_lapsed: boolean }[];
  authorizations: { id: string; source_id: string | null; pool_id: string; quantity: number; authorized_on: string; expires_on: string | null; resolution: string | null }[];
  /** Operations' decrypted fields the ledger does not carry. */
  operations: { id: string; source_id: string | null; unit_price: number | null }[];
  ledger: LedgerData;
}

export interface PlanAccount {
  ref: string;
  source_id: string;
  rows: RowRef[];
  data: Record<string, unknown>;
}
export interface PlanClass {
  ref: string;
  source_id: string;
  rows: RowRef[];
  data: Record<string, unknown>;
}
export interface PlanPool {
  ref: string;
  source_id: string;
  rows: RowRef[];
  data: { name: string; security_class_id: string; returns_lapsed: boolean };
}
export interface PlanAuthorization {
  ref: string;
  source_id: string;
  rows: RowRef[];
  data: { pool_id: string; quantity: number; authorized_on: string; expires_on: string | null; resolution: string | null; source_document: string };
}
export interface PlanOperation {
  ref: string;
  source_id: string;
  source_number: number | null;
  rows: RowRef[];
  op: Record<string, unknown>;
  lines: { account_id: string; security_class_id: string; quantity: number; pool_id?: string }[];
  /** The source's inscription date, else the effective date (inscription_inferred). */
  inscription_date: string;
  inscription_inferred: boolean;
  /** A correction of an operation already in the register (a conflict the admin chose to correct). */
  corrects?: string;
  reason?: string;
}
export interface PlanAccountUpdate {
  id: string;
  source_id: string;
  data: Record<string, unknown>;
  reason: string;
}

export interface Difference {
  scope: "holder" | "class" | "pool";
  account?: string;
  account_label?: string;
  class_code?: string;
  pool?: string;
  measure?: "granted" | "available";
  declared: number;
  computed: number;
}

export interface Plan {
  source: string;
  as_of: string | null;
  accounts: PlanAccount[];
  classes: PlanClass[];
  pools: PlanPool[];
  authorizations: PlanAuthorization[];
  operations: PlanOperation[];
  /** Accounts in the register whose details the admin chose to correct. */
  account_updates: PlanAccountUpdate[];
  /** Records the register already has, identical (same source id, same content): left as they are. */
  already: { accounts: number; classes: number; pools: number; authorizations: number; operations: number };
  /** Conflicts decided: kept as in the register, or corrected. */
  conflicts: { kept: number; corrected: number };
  excluded_rows: number;
  problems: Problem[];
  notices: Notice[];
  differences: Difference[];
  /** The register after publishing, on as_of, by effective date (null without movements). */
  preview: CapTable | null;
  /** The operations as validated (lines computed, numbers provisional), in plan order: what is written. */
  postings: ValidatedPosting[];
  /** The register after publishing (refs for the records this import creates). */
  ledger: LedgerData;
  /** Open problems that stop publishing. */
  blocking: number;
  labels: Record<string, string>;
}

export interface PlanInput {
  source: string;
  files: string[];
  rows: StagedRow[];
  resolutions: Record<string, Resolution>;
  existing: ExistingRegister;
  as_of?: string | null;
  /** Today (UTC): the inscription date of corrections recorded by this import. */
  today?: string;
  /** The import's reason (attribution of what it writes). */
  reason?: string;
  /** Id generator for lines and terms (publish passes random UUIDs; the default is deterministic). */
  newId?: () => string;
}

const WARNING_CODES = new Set(["account_birth_date", "account_nationality", "account_email"]);
const rowKey = (r: RowRef) => `row:${r.file}:${r.sheet}:${r.row}`;
const ref = (r: StagedRow): RowRef => ({ file: r.file, sheet: r.sheet, row: r.row });
const norm = (s: unknown) => normalizeLabel(s);
const codeKey = (s: unknown) => String(s ?? "").trim().toUpperCase();
const ACCOUNT_FIELDS = ["kind", "display_name", "first_name", "last_name", "birth_date", "birth_place", "nationality", "legal_name", "legal_form", "registration_number", "representative", "address", "email"] as const;

/** Where a record came from: "<payload> › movements[3]" (the 4th movement sent). */
export function rowLabel(files: string[], r: RowRef): string {
  return `${files[r.file] ?? `file ${r.file + 1}`} › ${r.sheet}[${r.row - 1}]`;
}

const cmp = (v: unknown): string | number | null => (v === undefined || v === null || v === "" ? null : typeof v === "number" ? v : String(v).trim());
function diff(fields: readonly string[], register: Record<string, unknown>, file: Record<string, unknown>): FieldDifference[] {
  const out: FieldDifference[] = [];
  for (const f of fields) {
    const a = cmp(register[f]);
    const b = cmp(file[f]);
    if (a === b) continue;
    if (typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase() && f === "email") continue;
    out.push({ field: f, register: a, file: b });
  }
  return out;
}
const diffText = (d: FieldDifference[]) => d.map((x) => `${x.field}: ${x.register ?? "(empty)"} → ${x.file ?? "(empty)"}`).join("; ");

/** Source ids of correction versions: "<sid>~v~<n>" (the record as corrected) and "<sid>~rev~<n>". */
const versionOf = (sid: string, ids: (string | null)[]) => {
  let best = 0;
  for (const x of ids) {
    const m = x && x.startsWith(`${sid}~v~`) ? Number(x.slice(sid.length + 3)) : NaN;
    if (Number.isInteger(m) && m > best) best = m;
  }
  return best;
};

export function buildPlan(input: PlanInput): Plan {
  const { source, files, resolutions, existing } = input;
  let counter = 0;
  const newId = input.newId ?? (() => `@id:${++counter}`);
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const ns = (kind: string, id: string) => `${source}:${kind}:${id}`;
  const problems = new Map<string, Problem>();
  const notices: Notice[] = [];
  const labels: Record<string, string> = {};
  const already = { accounts: 0, classes: 0, pools: 0, authorizations: 0, operations: 0 };
  const conflicts = { kept: 0, corrected: 0 };
  const decision = (key: string) => resolutions[key];
  const problem = (p: Omit<Problem, "resolution" | "blocking"> & { blocking?: boolean }) => {
    const prev = problems.get(p.key);
    if (prev) {
      prev.rows.push(...p.rows);
      return prev;
    }
    const resolution = decision(p.key);
    // A decision counts only when it is one this problem offers, pointing at an offered record.
    const picked = resolution && "id" in resolution ? resolution.id : resolution && "kind" in resolution ? resolution.kind : null;
    const resolved =
      resolution !== undefined &&
      p.options.includes(resolution.action) &&
      (picked === null || !p.candidates || p.candidates.some((c) => c.id === picked));
    const full: Problem = { ...p, blocking: (p.blocking ?? true) && !resolved, resolution: resolved ? resolution : undefined };
    problems.set(p.key, full);
    return full;
  };
  /** A conflict between the register and the file: keep, or (when offered) correct with a reason. */
  const conflict = (key: string, what: string, differences: FieldDifference[], rows: RowRef[], canCorrect: boolean, why?: string) => {
    const p = problem({
      key,
      kind: "conflict",
      message: `${what} is already in the register with different values (${diffText(differences)})${canCorrect ? "" : `: ${why ?? "it cannot be corrected by an import"}, keep it or correct it by hand`}`,
      rows,
      options: canCorrect ? ["keep", "correct"] : ["keep"],
      differences,
    });
    const d = p.resolution;
    if (d?.action === "correct") conflicts.corrected += 1;
    else if (d?.action === "keep") conflicts.kept += 1;
    return d?.action === "correct" ? d.reason : d?.action === "keep" ? "keep" : null;
  };
  for (const a of existing.accounts) labels[a.id] = a.display_name;
  for (const c of existing.classes) labels[c.id] = c.code;
  for (const p of existing.pools) labels[p.id] = p.name;

  // 1. Rows the admin excluded, and rows with problems of their own.
  let excluded_rows = 0;
  const rows: StagedRow[] = [];
  for (const r of input.rows) {
    if (decision(rowKey(r))?.action === "exclude") {
      excluded_rows += 1;
      continue;
    }
    const hard = r.issues.filter((i) => !WARNING_CODES.has(i.code));
    const soft = r.issues.filter((i) => WARNING_CODES.has(i.code));
    for (const i of soft) notices.push({ message: i.message, rows: [ref(r)] });
    if (hard.length) {
      problem({
        key: rowKey(r),
        kind: r.role === "movements" ? "incomplete_movement" : "invalid_row",
        message: hard.map((i) => i.message).join("; "),
        rows: [ref(r)],
        options: ["exclude"],
      });
      continue;
    }
    rows.push(r);
  }
  const byRole = (role: StagedRow["role"]) => rows.filter((r) => r.role === role);

  // 2. Accounts. A source id already in the register is that account (compared: a different holder
  // detail is a conflict). A name that matches another account (in the register or in the file)
  // needs the admin: same person, or a namesake?
  const accountRef = new Map<string, string>(); // ref -> target (an existing id or itself)
  const stagedAccounts = new Map<string, PlanAccount>();
  const stagedNames = new Map<string, string[]>();
  const account_updates: PlanAccountUpdate[] = [];
  const accountBySource = new Map(existing.accounts.filter((a) => a.source_id).map((a) => [a.source_id as string, a]));
  for (const r of byRole("accounts")) {
    const sid = ns("holder", r.source_id);
    const aref = `@a:${sid}`;
    const prev = stagedAccounts.get(aref);
    if (prev || accountRef.has(aref)) {
      if (prev && JSON.stringify(prev.data) !== JSON.stringify(r.data))
        problem({ key: rowKey(r), kind: "duplicate_source", message: `holder id ${r.source_id} appears twice with different details`, rows: [ref(r)], options: ["exclude"] });
      continue;
    }
    const parsed = AccountInput.safeParse({ ...r.data, source_id: sid });
    if (!parsed.success) {
      problem({ key: rowKey(r), kind: "invalid_row", message: issuesText(parsed.error), rows: [ref(r)], options: ["exclude"] });
      continue;
    }
    labels[aref] = parsed.data.display_name;
    const known = accountBySource.get(sid);
    if (known) {
      accountRef.set(aref, known.id);
      const d = diff(ACCOUNT_FIELDS, known as unknown as Record<string, unknown>, parsed.data as unknown as Record<string, unknown>);
      if (d.length === 0 || known.kind === undefined) {
        already.accounts += 1;
        continue;
      }
      const kindChange = d.some((x) => x.field === "kind");
      const r2 = conflict(`conflict:${sid}`, `holder ${r.source_id}`, d, [ref(r)], !kindChange, "a holder's kind (individual, legal entity) never changes");
      if (r2 && r2 !== "keep") {
        const data: Record<string, unknown> = {};
        for (const f of ACCOUNT_FIELDS) if (f !== "kind") data[f] = (parsed.data as Record<string, unknown>)[f] ?? null;
        account_updates.push({ id: known.id, source_id: sid, data, reason: r2 });
      }
      continue;
    }
    stagedAccounts.set(aref, { ref: aref, source_id: sid, rows: [ref(r)], data: { ...parsed.data } });
    const n = norm(parsed.data.display_name);
    stagedNames.set(n, [...(stagedNames.get(n) ?? []), aref]);
  }
  for (const acc of stagedAccounts.values()) {
    const n = norm(labels[acc.ref]);
    const inRegister = existing.accounts.filter((a) => !a.archived_at && norm(a.display_name) === n);
    const inFile = (stagedNames.get(n) ?? []).filter((x) => x !== acc.ref);
    if (inRegister.length === 0 && inFile.length === 0) {
      accountRef.set(acc.ref, acc.ref);
      continue;
    }
    const p = problem({
      key: `account:${acc.source_id}`,
      kind: "ambiguous_account",
      message: `"${labels[acc.ref]}" has the same name as ${[...inRegister.map((a) => `account "${a.display_name}" in the register`), ...inFile.map((x) => `another holder in the file (${x.split(":").pop()})`)].join(", ")}`,
      rows: acc.rows,
      options: ["create", "use"],
      candidates: [...inRegister.map((a) => ({ id: a.id, label: `${a.display_name} (register)` })), ...inFile.map((x) => ({ id: x, label: `${labels[x]} (file, ${x.split(":").pop()})` }))],
    });
    const d = p.resolution;
    accountRef.set(acc.ref, d?.action === "use" ? d.id : acc.ref);
  }
  /** Follow "use" decisions to the record an account ref finally stands for. */
  const finalAccount = (id: string): string => {
    let cur = id;
    for (let i = 0; i < 10 && accountRef.has(cur) && accountRef.get(cur) !== cur; i++) cur = accountRef.get(cur)!;
    return cur;
  };
  const accounts = [...stagedAccounts.values()].filter((a) => finalAccount(a.ref) === a.ref);

  const holderIndexByName = new Map<string, string[]>();
  for (const a of stagedAccounts.values()) {
    const n = norm(labels[a.ref]);
    holderIndexByName.set(n, [...(holderIndexByName.get(n) ?? []), a.ref]);
  }
  const resolveHolder = (t: string | null | undefined, at: RowRef): string | null => {
    if (!t) return null;
    const aref = `@a:${ns("holder", t)}`;
    if (stagedAccounts.has(aref) || accountRef.has(aref)) return finalAccount(aref);
    const ex = accountBySource.get(ns("holder", t));
    if (ex) return ex.id;
    const n = norm(t);
    const staged = holderIndexByName.get(n) ?? [];
    const targets = new Set(staged.map(finalAccount));
    if (targets.size === 1) return [...targets][0];
    if (targets.size === 0) {
      const reg = existing.accounts.filter((a) => !a.archived_at && norm(a.display_name) === n);
      if (reg.length === 1) return reg[0].id;
    }
    const p = problem({
      key: `holder:${n}`,
      kind: "unknown_holder",
      message: targets.size > 1 ? `"${t}" matches several holders` : `"${t}" is not a holder in the file or the register`,
      rows: [at],
      options: ["use"],
      candidates: [
        ...[...targets].map((id) => ({ id, label: labels[id] ?? id })),
        ...existing.accounts.filter((a) => !a.archived_at).map((a) => ({ id: a.id, label: `${a.display_name} (register)` })),
        ...accounts.map((a) => ({ id: a.ref, label: `${labels[a.ref]} (file)` })),
      ].filter((c, i, all) => all.findIndex((x) => x.id === c.id) === i),
    });
    return p.resolution?.action === "use" ? finalAccount(p.resolution.id) : null;
  };

  // 3. Classes, by code. Two passes: a right's underlying class may come later in the sheet.
  const classByCode = new Map<string, { id: string; kind: InstrumentKind | null; underlying: string | null; ratio: { num: number; den: number } | null }>();
  for (const c of existing.classes)
    classByCode.set(codeKey(c.code), {
      id: c.id,
      kind: c.kind,
      underlying: c.underlying_class_id,
      ratio: c.exercise_ratio_numerator && c.exercise_ratio_denominator ? { num: c.exercise_ratio_numerator, den: c.exercise_ratio_denominator } : null,
    });
  const stagedClassRows: { r: StagedRow; cref: string; sid: string; kind: InstrumentKind | null }[] = [];
  for (const r of byRole("classes")) {
    const d = r.data as { code: string; name: string; kind: InstrumentKind | null; instrument_label: string | null; instrument_status: string; instrument_candidates: InstrumentKind[] } & Record<string, unknown>;
    const sid = ns("class", r.source_id);
    const ex = existing.classes.find((c) => c.source_id === sid);
    if (ex) {
      const rd = r.data as { ratio: { num: number; den: number } | null; underlying: string | null };
      const share = d.kind ? INSTRUMENT_CATEGORY[d.kind] === "share" : ex.category === "share";
      const differences = diff(
        ["code", "name", "kind", "nominal_value", "underlying", "ratio", "exercise_price", "characteristics", "created_on", "retired_on", "expires_on"],
        {
          code: ex.code,
          name: ex.name,
          kind: ex.kind,
          nominal_value: ex.nominal_value,
          underlying: ex.underlying_class_id ? codeKey(labels[ex.underlying_class_id]) : null,
          ratio: ex.exercise_ratio_numerator ? `${ex.exercise_ratio_numerator}:${ex.exercise_ratio_denominator}` : null,
          exercise_price: ex.exercise_price ?? null,
          characteristics: ex.characteristics,
          created_on: ex.created_on,
          retired_on: ex.retired_on,
          expires_on: ex.expires_on ?? null,
        },
        {
          code: d.code,
          name: d.name,
          kind: d.kind ?? ex.kind,
          nominal_value: share ? d.nominal_value : null,
          underlying: share ? null : rd.underlying ? codeKey(rd.underlying) : ex.underlying_class_id ? codeKey(labels[ex.underlying_class_id]) : null,
          ratio: share ? null : rd.ratio ? `${rd.ratio.num}:${rd.ratio.den}` : null,
          exercise_price: share ? null : d.exercise_price,
          characteristics: d.characteristics,
          created_on: d.created_on,
          retired_on: d.retired_on,
          expires_on: d.expires_on,
        }
      );
      if (differences.length && ex.characteristics !== undefined) conflict(`conflict:${sid}`, `class ${d.code}`, differences, [ref(r)], false, "a class's definition never changes in the register (later terms are dated versions)");
      else already.classes += 1;
      continue;
    }
    let kind = d.kind;
    if (!kind) {
      const p = problem({
        key: `instrument:${codeKey(d.code)}`,
        kind: "unknown_instrument",
        message: `class ${d.code}: instrument "${d.instrument_label ?? ""}" is ${d.instrument_status === "ambiguous" ? "ambiguous" : "not one the register knows"}; say which it is`,
        rows: [ref(r)],
        options: ["kind", "use"],
        candidates: (d.instrument_candidates.length ? d.instrument_candidates : INSTRUMENT_KINDS).map((k) => ({ id: k, label: k })),
      });
      if (p.resolution?.action === "kind") kind = p.resolution.kind;
      else if (p.resolution?.action === "use") {
        classByCode.set(codeKey(d.code), { id: p.resolution.id, kind: null, underlying: null, ratio: null });
        continue;
      } else {
        // Undecided: movements in this class wait for the decision (no second problem for them).
        classByCode.set(codeKey(d.code), { id: `@c:${sid}`, kind: null, underlying: null, ratio: null });
        continue;
      }
    }
    const same = existing.classes.find((c) => codeKey(c.code) === codeKey(d.code));
    if (same) {
      if (same.kind === kind) {
        already.classes += 1;
        notices.push({ message: `class ${d.code} is already in the register: the file's rows use it`, rows: [ref(r)] });
        continue;
      }
      const p = problem({
        key: `classdef:${codeKey(d.code)}`,
        kind: "class_conflict",
        message: `class ${d.code} is a ${kind} in the file but a ${same.kind} in the register`,
        rows: [ref(r)],
        options: ["use"],
        candidates: [{ id: same.id, label: `${same.code} (${same.kind}, register)` }],
      });
      if (p.resolution?.action === "use") classByCode.set(codeKey(d.code), { id: p.resolution.id, kind: same.kind, underlying: same.underlying_class_id, ratio: null });
      continue;
    }
    const cref = `@c:${sid}`;
    labels[cref] = d.code;
    const rd = r.data as { ratio: { num: number; den: number } | null };
    classByCode.set(codeKey(d.code), { id: cref, kind, underlying: null, ratio: rd.ratio });
    stagedClassRows.push({ r, cref, sid, kind });
  }
  const classProblem = (code: string, at: RowRef, why = "is not a class in the file or the register") => {
    const p = problem({
      key: `class:${codeKey(code)}`,
      kind: "unknown_class",
      message: `class "${code}" ${why}`,
      rows: [at],
      options: ["use"],
      candidates: [...classByCode.entries()].map(([c, v]) => ({ id: v.id, label: c })),
    });
    return p.resolution?.action === "use" ? p.resolution.id : null;
  };
  const resolveClass = (code: string | null | undefined, at: RowRef): string | null => {
    if (!code) return null;
    return classByCode.get(codeKey(code))?.id ?? classProblem(code, at);
  };
  const classInfo = (id: string) => [...classByCode.values()].find((v) => v.id === id) ?? null;
  const classes: PlanClass[] = [];
  for (const { r, cref, sid, kind } of stagedClassRows) {
    const d = r.data as Record<string, unknown> & { ratio: { num: number; den: number } | null };
    const underlying = d.underlying ? resolveClass(String(d.underlying), ref(r)) : null;
    const attached = d.attached_to ? resolveClass(String(d.attached_to), ref(r)) : null;
    const share = INSTRUMENT_CATEGORY[kind!] === "share";
    const data = {
      code: String(d.code),
      name: String(d.name),
      kind: kind!,
      nominal_value: share ? (d.nominal_value as number | null) : null,
      currency: d.currency as string,
      underlying_class_id: share ? null : underlying,
      exercise_ratio_numerator: share ? null : d.ratio?.num ?? null,
      exercise_ratio_denominator: share ? null : d.ratio?.den ?? null,
      exercise_price: share ? null : (d.exercise_price as number | null),
      attached_to_class_id: attached,
      characteristics: d.characteristics as string | null,
      created_on: d.created_on as string,
      retired_on: d.retired_on as string | null,
      expires_on: d.expires_on as string | null,
      source_id: sid,
    };
    // Refs are not UUIDs: validate with a placeholder, keep the ref.
    const placeholder = "00000000-0000-4000-8000-000000000000";
    const check = ClassInput.safeParse({
      ...data,
      underlying_class_id: data.underlying_class_id ? placeholder : null,
      attached_to_class_id: data.attached_to_class_id ? placeholder : null,
    });
    if (!check.success) {
      problem({ key: rowKey(ref(r)), kind: "invalid_row", message: `class ${data.code}: ${issuesText(check.error)}`, rows: [ref(r)], options: ["exclude"] });
      continue;
    }
    const info = classByCode.get(codeKey(data.code))!;
    info.underlying = data.underlying_class_id;
    classes.push({ ref: cref, source_id: sid, rows: [ref(r)], data });
  }
  // Share classes first: a right's underlying class exists when the right is written.
  classes.sort((a, b) => Number(INSTRUMENT_CATEGORY[b.data.kind as InstrumentKind] === "share") - Number(INSTRUMENT_CATEGORY[a.data.kind as InstrumentKind] === "share"));

  // 4. Pools (one per name) and their dated authorizations.
  const poolByName = new Map<string, string>();
  for (const p of existing.pools) poolByName.set(norm(p.name), p.id);
  const pools: PlanPool[] = [];
  const authorizations: PlanAuthorization[] = [];
  const countedPools = new Set<string>();
  const authSources = existing.authorizations.map((a) => a.source_id);
  const authSourceSet = new Set(authSources);
  for (const r of byRole("pools")) {
    const d = r.data as { name: string; class: string; quantity: number; authorized_on: string; expires_on: string | null; resolution: string | null; returns_lapsed: boolean };
    const n = norm(d.name);
    let pid = poolByName.get(n);
    if (pid && !pid.startsWith("@") && !countedPools.has(pid)) {
      countedPools.add(pid);
      already.pools += 1;
    }
    if (!pid) {
      const sid = ns("pool", n);
      const known = existing.pools.find((p) => p.source_id === sid);
      if (known) {
        pid = known.id;
        if (!countedPools.has(pid)) {
          countedPools.add(pid);
          already.pools += 1;
        }
      } else {
        const cls = resolveClass(d.class, ref(r));
        if (!cls) continue;
        const info = classInfo(cls);
        if (info?.kind && INSTRUMENT_CATEGORY[info.kind] !== "right") {
          problem({ key: rowKey(ref(r)), kind: "invalid_row", message: `pool ${d.name}: class ${d.class} is a share class; a pool holds rights`, rows: [ref(r)], options: ["exclude"] });
          continue;
        }
        pid = `@p:${sid}`;
        labels[pid] = d.name;
        pools.push({ ref: pid, source_id: sid, rows: [ref(r)], data: { name: d.name, security_class_id: cls, returns_lapsed: d.returns_lapsed } });
      }
      poolByName.set(n, pid);
    }
    const asid = ns("authorization", r.source_id);
    const data = { pool_id: pid, quantity: d.quantity, authorized_on: d.authorized_on, expires_on: d.expires_on, resolution: d.resolution, source_document: rowLabel(files, ref(r)) };
    if (authSourceSet.has(asid)) {
      // The authorization as the register has it now: its latest corrected version, else the original.
      const v = versionOf(asid, authSources);
      const cur = existing.authorizations.find((a) => a.source_id === (v ? `${asid}~v~${v}` : asid))!;
      const differences = diff(["pool", "quantity", "authorized_on", "expires_on", "resolution"], { ...cur, pool: labels[cur.pool_id] ?? cur.pool_id }, { ...data, pool: labels[pid] ?? pid });
      if (differences.length === 0) {
        already.authorizations += 1;
        continue;
      }
      const why = differences.some((x) => x.field === "pool") ? "it moved to another pool" : undefined;
      const reason = conflict(`conflict:${asid}`, `pool authorization ${r.source_id} (${d.name})`, differences, [ref(r)], !why, why);
      if (reason && reason !== "keep") {
        // Append-only: reverse the authorization as it stands, then add the new one.
        authorizations.push({ ref: `@z:${asid}~rev~${v + 1}`, source_id: `${asid}~rev~${v + 1}`, rows: [ref(r)], data: { pool_id: cur.pool_id, quantity: -cur.quantity, authorized_on: cur.authorized_on, expires_on: cur.expires_on, resolution: `Correction of ${r.source_id}: ${reason}`.slice(0, 500), source_document: data.source_document } });
        authorizations.push({ ref: `@z:${asid}~v~${v + 1}`, source_id: `${asid}~v~${v + 1}`, rows: [ref(r)], data });
      }
      continue;
    }
    authorizations.push({ ref: `@z:${asid}`, source_id: asid, rows: [ref(r)], data });
  }
  const resolvePool = (name: string | null | undefined, at: RowRef): string | null | undefined => {
    if (!name) return undefined;
    const id = poolByName.get(norm(name));
    if (id) return id;
    const p = problem({
      key: `pool:${norm(name)}`,
      kind: "unknown_pool",
      message: `pool "${name}" is not in the file or the register`,
      rows: [at],
      options: ["use"],
      candidates: [...poolByName.entries()].map(([k, v]) => ({ id: v, label: labels[v] ?? k })),
    });
    return p.resolution?.action === "use" ? p.resolution.id : null;
  };

  // 5. Movements: rows sharing a movement id are one operation (several holders, or both sides).
  const groups = new Map<string, StagedRow[]>();
  for (const r of byRole("movements")) {
    const sid = ns("op", r.source_id);
    const arr = groups.get(sid);
    if (arr) arr.push(r);
    else groups.set(sid, [r]);
  }
  const existingOps = new Map(existing.operations.filter((o) => o.source_id).map((o) => [o.source_id as string, o]));
  const linesByOp = new Map<string, LedgerData["lines"]>();
  for (const l of existing.ledger.lines) {
    const arr = linesByOp.get(l.operation_id);
    if (arr) arr.push(l);
    else linesByOp.set(l.operation_id, [l]);
  }
  const ledgerOps = new Map(existing.ledger.operations.map((o) => [o.id, o]));
  const correctedBy = new Map(existing.ledger.operations.filter((o) => o.corrects_operation_id && o.status === "posted").map((o) => [o.corrects_operation_id!, o.id]));
  const operations: PlanOperation[] = [];
  const corrections: PlanOperation[] = [];
  for (const [sid, g] of groups) {
    const at = g.map(ref);
    const opKey = `op:${sid}`;
    if (decision(opKey)?.action === "exclude") {
      excluded_rows += g.length;
      continue;
    }
    const d0 = md(g[0]);
    const groupProblem = (message: string) =>
      problem({ key: opKey, kind: "incomplete_movement", message: `movement ${sid.split(":").pop()}: ${message}`, rows: at, options: ["exclude"] });
    if (g.some((r) => md(r).kind !== d0.kind || md(r).effective_date !== d0.effective_date)) {
      groupProblem("its rows do not share one type and one date");
      continue;
    }
    const built = buildMovement(d0.kind!, g, { resolveHolder, resolveClass, resolvePool, classInfo });
    if ("error" in built) {
      if (built.error) groupProblem(built.error);
      continue;
    }
    const numbers = g.map((r) => md(r).number).filter((n): n is number => n !== null);
    const docs = [...new Set(g.map((r) => md(r).document).filter(Boolean))];
    const inscriptions = [...new Set(g.map((r) => md(r).inscription_date).filter(Boolean))] as string[];
    if (inscriptions.length > 1) {
      groupProblem("its rows do not share one inscription date");
      continue;
    }
    const op: Record<string, unknown> = {
      kind: d0.kind,
      effective_date: d0.effective_date,
      description: d0.description ?? d0.type_label ?? undefined,
      unit_price: d0.unit_price ?? undefined,
      source_id: sid,
      source_document: [
        numbers.length ? `${source} no. ${[...new Set(numbers)].join(", ")}` : null,
        `${files[g[0].file] ?? "file"} › ${g[0].sheet}[${g.map((r) => r.row - 1).join(", ")}]`,
        docs.length ? `document: ${docs.join("; ")}` : null,
      ]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 300),
      ...built.op,
    };
    const planned: PlanOperation = {
      ref: `@o:${sid}`,
      source_id: sid,
      source_number: numbers.length ? Math.min(...numbers) : null,
      rows: at,
      op,
      lines: built.lines,
      inscription_date: inscriptions[0] ?? String(d0.effective_date),
      inscription_inferred: inscriptions.length === 0,
    };
    // Known source id: compare with the operation as the register has it (corrected, if it was).
    const known = existingOps.get(sid);
    if (known) {
      const orig = ledgerOps.get(known.id);
      const asIs = correctedBy.get(known.id) ?? known.id;
      const regLines = (linesByOp.get(asIs) ?? []).filter((l) => asIs === known.id || !l.reverses_line_id);
      const lineKey = (l: { account_id: string; security_class_id: string; quantity: number; pool_id?: string | null }) => `${labels[l.account_id] ?? l.account_id} ${labels[l.security_class_id] ?? l.security_class_id} ${l.quantity}${l.pool_id ? ` (pool ${labels[l.pool_id] ?? l.pool_id})` : ""}`;
      const fileLines = orig?.kind === "split" ? [] : built.lines;
      const regLineText = orig?.kind === "split" ? "" : regLines.map(lineKey).sort().join(", ");
      const differences = diff(
        ["kind", "effective_date", "lines", "ratio", "unit_price", "nominal_value_after"],
        {
          kind: orig?.kind,
          effective_date: orig?.effective_date,
          lines: regLineText,
          ratio: orig?.ratio_numerator ? `${orig.ratio_numerator}:${orig.ratio_denominator}` : null,
          unit_price: known.unit_price,
          nominal_value_after: orig?.nominal_value_after ?? null,
        },
        {
          kind: op.kind,
          effective_date: op.effective_date,
          lines: fileLines.map(lineKey).sort().join(", "),
          ratio: op.ratio_numerator ? `${op.ratio_numerator}:${op.ratio_denominator}` : null,
          unit_price: (op.unit_price as number | undefined) ?? null,
          nominal_value_after: (op.nominal_value_after as number | undefined) ?? null,
        }
      );
      if (differences.length === 0) {
        already.operations += 1;
        continue;
      }
      // A correction reverses the lines and records new ones on the same date; it cannot change the
      // kind or the date, correct a split or a pool grant, or correct twice.
      const why =
        correctedBy.has(known.id)
          ? "it was already corrected once"
          : differences.some((x) => x.field === "kind" || x.field === "effective_date" || x.field === "ratio" || x.field === "nominal_value_after")
            ? "a correction keeps the operation's kind, date and ratio"
            : built.lines.some((l) => l.pool_id) || regLines.some((l) => l.pool_id)
              ? "a pool grant is corrected with a cancellation"
              : undefined;
      const reason = conflict(`conflict:${sid}`, `movement ${sid.split(":").pop()}`, differences, at, !why, why);
      if (reason && reason !== "keep" && decision(`correction:${sid}`)?.action !== "keep")
        corrections.push({
          ...planned,
          ref: `@o:${sid}~v~1`,
          source_id: `${sid}~v~1`,
          op: { kind: "correction", corrects_operation_id: known.id, description: `Re-import of ${sid.split(":").pop()}: ${reason}`.slice(0, 2000), source_id: `${sid}~v~1`, source_document: op.source_document },
          inscription_date: today,
          inscription_inferred: false,
          corrects: known.id,
          reason,
        });
      continue;
    }
    if (decision(opKey)?.action === "accept") {
      planned.op.adjustment = true;
      planned.reason = (decision(opKey) as { reason: string }).reason;
    }
    operations.push(planned);
  }
  operations.sort((a, b) => {
    const da = String(a.op.effective_date), db = String(b.op.effective_date);
    if (da !== db) return da < db ? -1 : 1;
    const na = a.source_number ?? Number.MAX_SAFE_INTEGER, nb = b.source_number ?? Number.MAX_SAFE_INTEGER;
    if (na !== nb) return na - nb;
    const ra = a.rows[0], rb = b.rows[0];
    return ra.file - rb.file || (ra.sheet < rb.sheet ? -1 : ra.sheet > rb.sheet ? 1 : 0) || ra.row - rb.row;
  });
  const numbered = operations.filter((o) => o.source_number !== null);
  if (numbered.length && numbered.some((o, i) => i > 0 && o.source_number! <= numbered[i - 1].source_number!))
    notices.push({ message: `the source's operation numbers are not in date order: the register numbers operations in date order, so they will differ (each keeps its source number in its reference)`, rows: [] });
  const inferred = operations.filter((o) => o.inscription_inferred);
  if (inferred.length)
    notices.push({ message: `${inferred.length} movement${inferred.length > 1 ? "s have" : " has"} no inscription date in the source: the movement's date is used and flagged as inferred`, rows: inferred.slice(0, 20).flatMap((o) => o.rows.slice(0, 1)) });
  const allOps = [...operations, ...corrections];

  // 6. Validate everything at once against the register as it is plus what this import creates:
  // the same rules as a manual posting (lib/register/validate.ts), one pass over history.
  const maxAccount = Math.max(0, ...(existing.ledger.accounts ?? []).map((a) => a.account_number));
  const known = new Set([...existing.ledger.classes.map((c) => c.id), ...classes.map((c) => c.ref)]);
  const ledger: LedgerData = {
    ...existing.ledger,
    classes: [
      ...existing.ledger.classes,
      ...classes.map((c) => {
        const d = c.data as Record<string, unknown> & { kind: InstrumentKind };
        return {
          id: c.ref,
          code: String(d.code),
          name: String(d.name),
          kind: d.kind,
          category: INSTRUMENT_CATEGORY[d.kind],
          nominal_value: d.nominal_value as number | null,
          currency: String(d.currency),
          underlying_class_id: d.underlying_class_id as string | null,
          exercise_ratio_numerator: d.exercise_ratio_numerator as number | null,
          exercise_ratio_denominator: d.exercise_ratio_denominator as number | null,
          exercise_price: d.exercise_price as number | null,
          characteristics: d.characteristics as string | null,
          created_on: String(d.created_on),
          retired_on: d.retired_on as string | null,
        };
      }),
    ],
    pools: [...existing.ledger.pools, ...pools.map((p) => ({ id: p.ref, name: p.data.name, security_class_id: p.data.security_class_id, returns_lapsed: p.data.returns_lapsed }))],
    authorizations: [...existing.ledger.authorizations, ...authorizations.map((a) => ({ id: a.ref, pool_id: a.data.pool_id, quantity: a.data.quantity, authorized_on: a.data.authorized_on, expires_on: a.data.expires_on }))],
    accounts: existing.ledger.accounts ? [...existing.ledger.accounts, ...accounts.map((a, i) => ({ id: a.ref, account_number: maxAccount + i + 1 }))] : undefined,
  };
  const validOps = allOps.filter((o) => o.lines.every((l) => known.has(l.security_class_id)) && (!o.op.security_class_id || known.has(String(o.op.security_class_id))));
  const inputs: PostingInput[] = validOps.map((o) => ({
    op: {
      id: o.ref,
      kind: o.op.kind as OperationKind,
      effective_date: o.corrects ? null : String(o.op.effective_date),
      inscription_date: o.inscription_date,
      security_class_id: (o.op.security_class_id as string | undefined) ?? null,
      ratio_numerator: (o.op.ratio_numerator as number | undefined) ?? null,
      ratio_denominator: (o.op.ratio_denominator as number | undefined) ?? null,
      rounding: (o.op.rounding as Rounding | undefined) ?? null,
      nominal_value_after: (o.op.nominal_value_after as number | undefined) ?? null,
      corrects_operation_id: o.corrects ?? null,
      adjustment: o.op.adjustment === true,
    },
    lines: o.lines,
    origin: "import",
    reason: o.reason ?? input.reason ?? `Import ${source}`,
  }));
  const result = validatePostings(ledger, inputs, { today, newId });
  if (!result.ok) {
    for (const issue of result.issues) {
      const o = issue.index !== undefined ? validOps[issue.index] : undefined;
      const sid = o?.source_id.replace(/~v~1$/, "");
      if (o?.corrects) {
        problem({ key: `correction:${sid}`, kind: issue.code === "pool_over_granted" ? "pool_over_granted" : "negative_balance", message: `correcting movement ${sid!.split(":").pop()} is not possible: ${issue.message}`, rows: o.rows, options: ["keep"] });
        continue;
      }
      const key = o ? `op:${o.source_id}` : "register";
      const kind = issue.code === "negative_balance" ? "negative_balance" : issue.code === "pool_over_granted" ? "pool_over_granted" : issue.code === "ratio_not_terms" ? "terms_mismatch" : "incomplete_movement";
      problem({
        key,
        kind,
        message: o ? `movement ${o.source_id.split(":").pop()}: ${issue.message.replace(/@[a-z]:[^ ]+/g, (r) => labels[r] ?? r)}` : issue.message,
        rows: o?.rows ?? [],
        options: kind === "terms_mismatch" ? ["exclude", "accept"] : o ? ["exclude"] : [],
      });
    }
  }
  // Reconciliation date: the payload's last movement (whether new, already there or corrected).
  const lastMove = byRole("movements").map((r) => md(r).effective_date).filter(Boolean).sort().pop() ?? null;
  const as_of = input.as_of ?? lastMove;
  const preview = as_of && operations.length + existing.ledger.operations.length > 0 ? capTable(result.ledger, { asOf: as_of, basis: "effective" }) : null;

  // 7. Reconcile with the source's own cap table (by holder and class) and pool figures.
  const differences: Difference[] = [];
  const declaredRows = byRole("cap_table").filter((r) => !r.data.total);
  if (preview && declaredRows.length) {
    const declared = new Map<string, number>();
    for (const r of declaredRows) {
      const d = r.data as { holder: string; class: string; quantity: number };
      const acct = resolveHolder(d.holder, ref(r));
      const cls = resolveClass(d.class, ref(r));
      if (!acct || !cls) continue;
      declared.set(`${acct}|${cls}`, (declared.get(`${acct}|${cls}`) ?? 0) + d.quantity);
    }
    const computed = new Map<string, number>();
    for (const h of preview.holdings) computed.set(`${h.account_id}|${h.security_class_id}`, h.quantity);
    const keys = new Set([...declared.keys(), ...computed.keys()]);
    const perClass = new Map<string, { d: number; c: number }>();
    for (const k of keys) {
      const [acct, cls] = k.split("|");
      const dq = declared.get(k) ?? 0;
      const cq = computed.get(k) ?? 0;
      const t = perClass.get(cls) ?? { d: 0, c: 0 };
      t.d += dq;
      t.c += cq;
      perClass.set(cls, t);
      if (dq !== cq) differences.push({ scope: "holder", account: acct, account_label: labels[acct] ?? acct, class_code: labels[cls] ?? cls, declared: dq, computed: cq });
    }
    for (const [cls, t] of perClass) if (t.d !== t.c) differences.push({ scope: "class", class_code: labels[cls] ?? cls, declared: t.d, computed: t.c });
  } else if (byRole("movements").length && !declaredRows.length) {
    notices.push({ message: "no cap table sheet in the batch: nothing to reconcile the movements against", rows: [] });
  }
  if (preview) {
    const declaredPool = new Map<string, { granted: number | null; available: number | null }>();
    for (const r of byRole("pools")) {
      const d = r.data as { name: string; declared_granted: number | null; declared_available: number | null };
      const id = poolByName.get(norm(d.name));
      if (!id) continue;
      const cur = declaredPool.get(id) ?? { granted: null, available: null };
      declaredPool.set(id, { granted: d.declared_granted ?? cur.granted, available: d.declared_available ?? cur.available });
    }
    for (const ps of preview.pools) {
      const dp = declaredPool.get(ps.pool_id);
      if (!dp) continue;
      if (dp.granted !== null && dp.granted !== ps.granted - ps.returned) differences.push({ scope: "pool", pool: labels[ps.pool_id] ?? ps.name, measure: "granted", declared: dp.granted, computed: ps.granted - ps.returned });
      if (dp.available !== null && dp.available !== ps.available) differences.push({ scope: "pool", pool: labels[ps.pool_id] ?? ps.name, measure: "available", declared: dp.available, computed: ps.available });
    }
  }
  if (differences.length)
    problem({
      key: "differences",
      kind: "differences",
      message: `${differences.length} difference${differences.length > 1 ? "s" : ""} between the source's cap table and the register this import produces on ${as_of}`,
      rows: [],
      options: ["accept"],
    });

  const list = [...problems.values()];
  const kept = new Set(result.postings.map((p) => p.op.id));
  return {
    source,
    as_of,
    accounts,
    classes,
    pools,
    authorizations,
    operations: allOps.filter((o) => kept.has(o.ref)),
    account_updates,
    already,
    conflicts,
    excluded_rows,
    problems: list,
    notices,
    differences,
    preview,
    postings: result.postings,
    ledger: result.ledger,
    blocking: list.filter((p) => p.blocking).length,
    labels,
  };
}

const md = (r: StagedRow) => r.data as unknown as MovementData;

interface MovementData {
  kind: OperationKind | null;
  type_label: string | null;
  effective_date: string;
  inscription_date: string | null;
  number: number | null;
  from: string | null;
  to: string | null;
  class: string | null;
  quantity: number | null;
  to_class: string | null;
  to_quantity: number | null;
  ratio: { num: number; den: number } | null;
  nominal_value_after: number | null;
  unit_price: number | null;
  pool: string | null;
  description: string | null;
  document: string | null;
}

interface Resolvers {
  resolveHolder: (t: string | null | undefined, at: RowRef) => string | null;
  resolveClass: (code: string | null | undefined, at: RowRef) => string | null;
  resolvePool: (name: string | null | undefined, at: RowRef) => string | null | undefined;
  classInfo: (id: string) => { kind: InstrumentKind | null; underlying: string | null; ratio: { num: number; den: number } | null } | null;
}

type Built = { op: Record<string, unknown>; lines: PlanOperation["lines"] } | { error: string | null };

/** One operation from its rows. `{error: null}`: a reference is unresolved (already a problem). */
function buildMovement(kind: OperationKind, g: StagedRow[], rv: Resolvers): Built {
  const lines: PlanOperation["lines"] = [];
  let unresolved = false;
  const need = <T>(v: T | null | undefined): T => {
    if (v === null || v === undefined) unresolved = true;
    return v as T;
  };
  const pool = (d: MovementData, at: RowRef) => {
    const p = rv.resolvePool(d.pool, at);
    if (p === null) unresolved = true;
    return p ? { pool_id: p } : {};
  };
  const at = (r: StagedRow) => ({ file: r.file, sheet: r.sheet, row: r.row });
  switch (kind) {
    case "issuance":
    case "cancellation":
    case "transfer": {
      for (const r of g) {
        const d = md(r);
        const cls = need(rv.resolveClass(d.class, at(r)));
        if (kind === "issuance") lines.push({ account_id: need(rv.resolveHolder(d.to, at(r))), security_class_id: cls, quantity: d.quantity!, ...pool(d, at(r)) });
        else if (kind === "cancellation") lines.push({ account_id: need(rv.resolveHolder(d.from ?? d.to, at(r))), security_class_id: cls, quantity: -d.quantity!, ...pool(d, at(r)) });
        else {
          lines.push({ account_id: need(rv.resolveHolder(d.from, at(r))), security_class_id: cls, quantity: -d.quantity! });
          lines.push({ account_id: need(rv.resolveHolder(d.to, at(r))), security_class_id: cls, quantity: d.quantity! });
        }
      }
      if (unresolved) return { error: null };
      if (kind === "transfer" && lines.some((l, i) => i % 2 === 1 && l.account_id === lines[i - 1].account_id)) return { error: "transfers to the same holder" };
      return { op: {}, lines };
    }
    case "split": {
      const d = md(g[0]);
      if (g.length > 1) return { error: "a split is one row" };
      const cls = need(rv.resolveClass(d.class, at(g[0])));
      if (unresolved) return { error: null };
      return {
        op: { security_class_id: cls, ratio_numerator: d.ratio!.num, ratio_denominator: d.ratio!.den, rounding: "down", nominal_value_after: d.nominal_value_after ?? undefined },
        lines: [],
      };
    }
    case "conversion":
    case "exercise": {
      const d0 = md(g[0]);
      const from = need(rv.resolveClass(d0.class, at(g[0])));
      if (unresolved) return { error: null };
      const fromInfo = rv.classInfo(from);
      const toCode = d0.to_class;
      const to = toCode ? need(rv.resolveClass(toCode, at(g[0]))) : kind === "exercise" ? fromInfo?.underlying ?? null : null;
      if (unresolved) return { error: null };
      if (!to) return { error: "no resulting class (and the right has no underlying class)" };
      if (g.some((r) => md(r).class !== d0.class || md(r).to_class !== d0.to_class))
        return { error: "its rows do not share one class and one resulting class" };
      // The ratio: given, else the right's own (exercise), else the quantities' (reduced).
      let ratio = d0.ratio ?? (kind === "exercise" && !g.some((r) => md(r).to_quantity !== null) ? fromInfo?.ratio ?? null : null);
      if (!ratio) {
        const r0 = g.find((r) => md(r).to_quantity !== null);
        if (!r0) return { error: "no ratio and no resulting quantity" };
        const q = md(r0).quantity!, tq = md(r0).to_quantity!;
        const k = gcd(tq, q);
        ratio = { num: tq / k, den: q / k };
      }
      const modes: Rounding[] = ["down", "nearest", "up"];
      const mode = modes.find((m) => g.every((r) => {
        const d = md(r);
        return d.to_quantity === null || applyRatio(d.quantity!, ratio!.num, ratio!.den, m) === d.to_quantity;
      }));
      if (!mode) return { error: `the resulting quantities do not follow one ratio (${ratio.num}:${ratio.den})` };
      for (const r of g) {
        const d = md(r);
        const holder = need(rv.resolveHolder(d.from ?? d.to, at(r)));
        const out = applyRatio(d.quantity!, ratio.num, ratio.den, mode);
        if (out <= 0) return { error: `${d.quantity} at ${ratio.num}:${ratio.den} gives no share` };
        lines.push({ account_id: holder, security_class_id: from, quantity: -d.quantity!, ...pool(d, at(r)) });
        lines.push({ account_id: holder, security_class_id: to, quantity: out });
      }
      if (unresolved) return { error: null };
      return { op: { ratio_numerator: ratio.num, ratio_denominator: ratio.den, rounding: mode }, lines };
    }
    default:
      return { error: `a ${kind} cannot be imported` };
  }
}

/** A plan's decisions must point at records the plan offers: refuse anything else. */
export function validResolution(v: unknown): v is Resolution {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  switch (r.action) {
    case "create":
    case "exclude":
      return Object.keys(r).length === 1;
    case "use":
      return typeof r.id === "string" && r.id.length > 0 && r.id.length <= 300;
    case "kind":
      return typeof r.kind === "string" && (INSTRUMENT_KINDS as readonly string[]).includes(r.kind);
    case "keep":
      return Object.keys(r).length === 1;
    case "accept":
    case "correct":
      return typeof r.reason === "string" && r.reason.trim().length >= 3 && r.reason.length <= 1000;
    default:
      return false;
  }
}
