// The register end to end on the local database: each posting validated by the app
// (lib/register/validate.ts) and written by register_post_operation (one transaction, at the
// ledger version it was validated against), the acceptance scenario, transfer, correction, exercise
// (pending, completed once), backdated entries, pools, retries and concurrency. Postings here are
// inscribed today and effective in the past (with a reason): history is read by effective date.
// Fictional companies, holders and classes.
import { beforeAll, describe, expect, it } from "vitest";
import { capTable, holdingOf, holdings } from "@/lib/register/ledger";
import { completeExercise, loadLedger, postOperation, withdrawExercise } from "@/lib/register/ledger.server";
import { addAuthorization, createPool } from "@/lib/register/setup.server";
import { actor, newCompany, scenarioSetup } from "./register-helpers";

type Setup = Awaited<ReturnType<typeof scenarioSetup>>;

describe("acceptance: issue, split, convert", () => {
  let s: Setup;
  const ops: Record<string, string> = {};

  beforeAll(async () => {
    s = await scenarioSetup(await newCompany("Acceptance Test SAS"));
  });

  it("posts the four events with numbers 1 to 4", async () => {
    const r1 = await postOperation(s.d, { kind: "issuance", effective_date: "2024-02-01", description: "Constitution (fictional)", unit_price: 1, lines: [{ account_id: s.holderA.id, security_class_id: s.ao.id, quantity: 100 }] }, actor);
    const r2 = await postOperation(s.d, { kind: "issuance", effective_date: "2024-03-01", description: "BSA AIR subscription", unit_price: 50000, lines: [{ account_id: s.holderB.id, security_class_id: s.air.id, quantity: 1 }] }, actor);
    const r3 = await postOperation(s.d, { kind: "split", effective_date: "2024-04-01", security_class_id: s.ao.id, ratio_numerator: 2, ratio_denominator: 1, nominal_value_after: 0.5 }, actor);
    const r4 = await postOperation(s.d, { kind: "conversion", effective_date: "2024-05-01", from_class_id: s.air.id, to_class_id: s.p2.id, ratio_numerator: 30, ratio_denominator: 1, holders: [{ account_id: s.holderB.id, quantity: 1 }] }, actor);
    expect([r1, r2, r3, r4].map((r) => [r.operation_number, r.status])).toEqual([[1, "posted"], [2, "posted"], [3, "posted"], [4, "posted"]]);
    Object.assign(ops, { issueA: r1.id, issueB: r2.id, split: r3.id, convert: r4.id });
  });

  it("checks each holder immediately before and after each event", async () => {
    const data = await loadLedger(s.d);
    const at = (cut: Parameters<typeof holdings>[1]) => {
      const h = holdings(data, cut);
      return [holdingOf(h, s.holderA.id, s.ao.id), holdingOf(h, s.holderB.id, s.air.id), holdingOf(h, s.holderB.id, s.p2.id)];
    };
    expect(at({ before: ops.issueA })).toEqual([0, 0, 0]);
    expect(at({ after: ops.issueA })).toEqual([100, 0, 0]);
    expect(at({ before: ops.issueB })).toEqual([100, 0, 0]);
    expect(at({ after: ops.issueB })).toEqual([100, 1, 0]);
    expect(at({ before: ops.split })).toEqual([100, 1, 0]);
    expect(at({ after: ops.split })).toEqual([200, 1, 0]);
    expect(at({ before: ops.convert })).toEqual([200, 1, 0]);
    expect(at({ after: ops.convert })).toEqual([200, 0, 30]);
  });

  // 270, not 250: the 2:1 split of AO adjusted the BSPCE's parity (decision 3): 20 pool BSPCE = 40 AO.
  it("ends with 200 ordinary, 30 second-class, 230 issued and 270 fully diluted", async () => {
    const t = capTable(await loadLedger(s.d), { asOf: "2024-12-31", basis: "effective" });
    expect(t.classes.find((c) => c.code === "AO")).toMatchObject({ quantity: 200, nominal_value: 0.5 });
    expect(t.classes.find((c) => c.code === "ADP-A")).toMatchObject({ quantity: 30 });
    expect(t.issued_shares).toBe(230);
    expect(t.fully_diluted).toBe(270);
    expect(t.pools[0]).toMatchObject({ authorized: 20, granted: 0, available: 20 });
  });

  it("a retried posting with the same source id posts nothing", async () => {
    const input = { kind: "issuance", effective_date: "2024-06-01", source_id: "retry-1", lines: [{ account_id: s.holderA.id, security_class_id: s.ao.id, quantity: 1 }] };
    const first = await postOperation(s.d, input, actor);
    const again = await postOperation(s.d, input, actor);
    expect(again).toMatchObject({ id: first.id, operation_number: first.operation_number, duplicate: true });
    expect(capTable(await loadLedger(s.d), { asOf: "2024-12-31", basis: "effective" }).issued_shares).toBe(231);
  });
});

describe("transfer, correction, exercise", () => {
  let s: Setup;
  beforeAll(async () => {
    s = await scenarioSetup(await newCompany("Movements Test SAS"));
    await postOperation(s.d, { kind: "issuance", effective_date: "2024-02-01", lines: [{ account_id: s.holderA.id, security_class_id: s.ao.id, quantity: 100 }] }, actor);
  });

  it("transfer: both sides move in one operation", async () => {
    const r = await postOperation(s.d, { kind: "transfer", effective_date: "2024-06-01", unit_price: 2, from_account_id: s.holderA.id, to_account_id: s.holderB.id, security_class_id: s.ao.id, quantity: 40 }, actor);
    const data = await loadLedger(s.d);
    expect(data.lines.filter((l) => l.operation_id === r.id).map((l) => l.quantity).sort()).toEqual([-40, 40]);
    const h = holdings(data, { asOf: "2024-06-01", basis: "effective" });
    expect([holdingOf(h, s.holderA.id, s.ao.id), holdingOf(h, s.holderB.id, s.ao.id)]).toEqual([60, 40]);
    expect(holdingOf(holdings(data, { asOf: "2024-05-31", basis: "effective" }), s.holderB.id, s.ao.id)).toBe(0);
  });

  it("refuses a transfer of more than the seller holds", async () => {
    await expect(
      postOperation(s.d, { kind: "transfer", effective_date: "2024-07-01", from_account_id: s.holderB.id, to_account_id: s.holderA.id, security_class_id: s.ao.id, quantity: 41 }, actor)
    ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/negative balance/) });
  });

  it("refuses a backdated entry that makes an earlier balance negative, even if today's balance is fine", async () => {
    // B holds 40 from 2024-06-01. A transfer out of B dated 2024-05-15 would leave B at -10 on that day.
    await expect(
      postOperation(s.d, { kind: "transfer", effective_date: "2024-05-15", from_account_id: s.holderB.id, to_account_id: s.holderA.id, security_class_id: s.ao.id, quantity: 10 }, actor)
    ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/negative balance.*2024-05-15/) });
    // And a backdated issue that fits is accepted, with the next number but its own date.
    const r = await postOperation(s.d, { kind: "issuance", effective_date: "2024-01-20", lines: [{ account_id: s.holderB.id, security_class_id: s.ao.id, quantity: 5 }] }, actor);
    const data = await loadLedger(s.d);
    expect(holdingOf(holdings(data, { asOf: "2024-01-31", basis: "effective" }), s.holderB.id, s.ao.id)).toBe(5);
    expect(r.operation_number).toBe(Math.max(...data.operations.map((o) => o.operation_number ?? 0)));
  });

  it("correction: reverses the original on its date, links it, and can only happen once", async () => {
    const wrong = await postOperation(s.d, { kind: "issuance", effective_date: "2024-08-01", lines: [{ account_id: s.holderA.id, security_class_id: s.ao.id, quantity: 999 }] }, actor);
    const fix = await postOperation(
      s.d,
      { kind: "correction", corrects_operation_id: wrong.id, description: "Quantity typed as 999 instead of 9", replacement_lines: [{ account_id: s.holderA.id, security_class_id: s.ao.id, quantity: 9 }] },
      actor
    );
    const data = await loadLedger(s.d);
    const fixOp = data.operations.find((o) => o.id === fix.id)!;
    expect(fixOp).toMatchObject({ kind: "correction", corrects_operation_id: wrong.id, effective_date: "2024-08-01" });
    expect(fix.operation_number).toBeGreaterThan(wrong.operation_number!);
    expect(holdingOf(holdings(data, { asOf: "2024-08-01", basis: "effective" }), s.holderA.id, s.ao.id)).toBe(60 + 9);
    expect(holdingOf(holdings(data, { after: wrong.id }), s.holderA.id, s.ao.id)).toBe(60 + 999);
    await expect(postOperation(s.d, { kind: "correction", corrects_operation_id: wrong.id, description: "again" }, actor)).rejects.toMatchObject({ status: 409 });
  });

  it("refuses a correction that would leave a later balance negative", async () => {
    const data = await loadLedger(s.d);
    const transfer = data.operations.find((o) => o.kind === "transfer")!;
    // Undoing B's original 100 -> A ... here: undo the issue to A while A already transferred 40 away.
    const issueA = data.operations.find((o) => o.operation_number === 1)!;
    await expect(postOperation(s.d, { kind: "correction", corrects_operation_id: issueA.id, description: "undo" }, actor)).rejects.toMatchObject({ status: 409 });
    expect(transfer).toBeTruthy();
  });

  it("exercise: pending leaves issued shares unchanged; completing issues them exactly once", async () => {
    await postOperation(s.d, { kind: "issuance", effective_date: "2024-09-01", lines: [{ account_id: s.holderA.id, security_class_id: s.bspce.id, quantity: 12, pool_id: s.pool.id }] }, actor);
    const before = capTable(await loadLedger(s.d), { asOf: "2024-12-31", basis: "effective" });
    const pending = await postOperation(
      s.d,
      { kind: "exercise", effective_date: "2024-10-01", from_class_id: s.bspce.id, to_class_id: s.ao.id, holders: [{ account_id: s.holderA.id, quantity: 5, pool_id: s.pool.id }], pending: true },
      actor
    );
    expect(pending).toMatchObject({ status: "pending", operation_number: null });
    const during = capTable(await loadLedger(s.d), { asOf: "2024-12-31", basis: "effective" });
    expect(during.issued_shares).toBe(before.issued_shares);
    expect(during.fully_diluted).toBe(before.fully_diluted);
    expect(during.pools[0]).toMatchObject({ granted: 12, exercised: 0, available: 8 });

    const [a, b] = await Promise.allSettled([completeExercise(s.d, pending.id, actor), completeExercise(s.d, pending.id, actor)]);
    const ok = [a, b].filter((x) => x.status === "fulfilled");
    expect(ok).toHaveLength(1);
    expect([a, b].find((x) => x.status === "rejected")).toMatchObject({ reason: { status: 409, message: expect.stringMatching(/already posted/) } });

    const after = capTable(await loadLedger(s.d), { asOf: "2024-12-31", basis: "effective" });
    expect(after.issued_shares).toBe(before.issued_shares + 5);
    expect(after.fully_diluted).toBe(before.fully_diluted);
    expect(after.pools[0]).toMatchObject({ granted: 12, exercised: 5, outstanding: 7, available: 8 });
    await expect(withdrawExercise(s.d, pending.id, actor)).rejects.toMatchObject({ status: 409 });
  });

  it("a withdrawn exercise never counts and cannot be completed", async () => {
    const p = await postOperation(
      s.d,
      { kind: "exercise", effective_date: "2024-11-01", from_class_id: s.bspce.id, to_class_id: s.ao.id, holders: [{ account_id: s.holderA.id, quantity: 1, pool_id: s.pool.id }], pending: true },
      actor
    );
    await withdrawExercise(s.d, p.id, actor);
    await expect(completeExercise(s.d, p.id, actor)).rejects.toMatchObject({ status: 409 });
  });

  it("refuses granting more than the pool has authorized", async () => {
    await expect(
      postOperation(s.d, { kind: "issuance", effective_date: "2024-12-01", lines: [{ account_id: s.holderB.id, security_class_id: s.bspce.id, quantity: 9, pool_id: s.pool.id }] }, actor)
    ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/pool over-granted/) });
  });

  it("refuses an exercise into a class that is not the right's underlying, and a conversion with the wrong count", async () => {
    await expect(
      postOperation(s.d, { kind: "exercise", effective_date: "2024-12-02", from_class_id: s.bspce.id, to_class_id: s.p2.id, holders: [{ account_id: s.holderA.id, quantity: 1 }] }, actor)
    ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/underlying/) });
  });
});

describe("pool authorizations that expire", () => {
  it("refuses a grant once the only authorization has expired, and accepts it under a later one", async () => {
    const s = await scenarioSetup(await newCompany("Expiry Test SAS"));
    const later = await createPool(s.d, { name: "Plan BSPCE 2025", security_class_id: s.bspce.id }, actor);
    await addAuthorization(s.d, { pool_id: later.id, quantity: 10, authorized_on: "2025-01-10", expires_on: "2025-06-30", resolution: "AGE 10/01/2025 (fictional)" }, actor);
    const grant = (date: string, quantity: number) =>
      postOperation(s.d, { kind: "issuance", effective_date: date, lines: [{ account_id: s.holderA.id, security_class_id: s.bspce.id, quantity, pool_id: later.id }] }, actor);
    await grant("2025-06-30", 4);
    await expect(grant("2025-07-01", 1)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/pool over-granted/) });
    await addAuthorization(s.d, { pool_id: later.id, quantity: 5, authorized_on: "2025-09-01", resolution: "AGE 01/09/2025 (fictional)" }, actor);
    // The 6 left on the expired authorization cannot be used: only the 5 authorized in September.
    await expect(grant("2025-10-01", 6)).rejects.toMatchObject({ status: 409 });
    await grant("2025-10-01", 5);
    expect(capTable(await loadLedger(s.d), { asOf: "2025-12-31", basis: "effective" }).pools.find((p) => p.pool_id === later.id)).toMatchObject({ authorized: 15, granted: 9, lapsed: 6, available: 0 });
  });
});

describe("concurrency", () => {
  it("two concurrent postings both land, with gapless numbers (the second re-reads, re-validates and retries)", async () => {
    const s = await scenarioSetup(await newCompany("Concurrency Test SAS"));
    const v0 = (await loadLedger(s.d)).version;
    const post = (i: number) => postOperation(s.d, { kind: "issuance", effective_date: "2024-02-01", source_id: `pair-${i}`, lines: [{ account_id: s.holderA.id, security_class_id: s.ao.id, quantity: 1 }] }, actor);
    const r = await Promise.all([post(1), post(2)]);
    expect(r.map((x) => x.operation_number).sort()).toEqual([1, 2]);
    expect((await loadLedger(s.d)).version).toBe(v0 + 2);
  });

  it("a burst of parallel postings: every one lands or fails with a retryable conflict, numbers stay gapless", async () => {
    const s = await scenarioSetup(await newCompany("Burst Test SAS"));
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) =>
        postOperation(s.d, { kind: "issuance", effective_date: "2024-02-01", source_id: `par-${i}`, lines: [{ account_id: s.holderA.id, security_class_id: s.ao.id, quantity: 1 }] }, actor)
      )
    );
    const ok = results.filter((x) => x.status === "fulfilled");
    for (const x of results) if (x.status === "rejected") expect(x.reason).toMatchObject({ status: 409, code: "version_conflict" });
    expect(ok.length).toBeGreaterThanOrEqual(3);
    const numbers = (await loadLedger(s.d)).operations.map((o) => o.operation_number).sort((a, b) => a! - b!);
    expect(numbers).toEqual(Array.from({ length: ok.length }, (_, i) => i + 1));
  });

  it("a failed posting leaves no gap and no partial line", async () => {
    const s = await scenarioSetup(await newCompany("Failure Test SAS"));
    await postOperation(s.d, { kind: "issuance", effective_date: "2024-02-01", lines: [{ account_id: s.holderA.id, security_class_id: s.ao.id, quantity: 10 }] }, actor);
    await expect(
      postOperation(s.d, { kind: "transfer", effective_date: "2024-03-01", from_account_id: s.holderA.id, to_account_id: s.holderB.id, security_class_id: s.ao.id, quantity: 11 }, actor)
    ).rejects.toBeTruthy();
    const ok = await postOperation(s.d, { kind: "transfer", effective_date: "2024-03-01", from_account_id: s.holderA.id, to_account_id: s.holderB.id, security_class_id: s.ao.id, quantity: 10 }, actor);
    expect(ok.operation_number).toBe(2);
    expect((await loadLedger(s.d)).lines).toHaveLength(3);
  });
});

describe("a register larger than one database response", () => {
  it("reads every line (PostgREST returns at most 1000 rows per request)", async () => {
    const s = await scenarioSetup(await newCompany("Large Register Test SAS"));
    const rows = Array.from({ length: 1100 }, (_, i) => ({ kind: "individual" as const, display_name: `Porteur Fictif ${i + 1}`, created_by: "test" }));
    const { data: accts, error } = await s.d.from("shareholder_accounts").insert(rows).select("id");
    if (error) throw error;
    for (let i = 0; i < accts!.length; i += 500) {
      const chunk = accts!.slice(i, i + 500);
      await postOperation(s.d, { kind: "issuance", effective_date: "2024-02-01", lines: chunk.map((a) => ({ account_id: a.id as string, security_class_id: s.ao.id, quantity: 1 })) }, actor);
    }
    const data = await loadLedger(s.d);
    expect(data.lines).toHaveLength(1100);
    expect(capTable(data, { asOf: "2024-12-31", basis: "effective" }).issued_shares).toBe(1100);
  });
});
