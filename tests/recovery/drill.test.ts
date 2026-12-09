// Restore drill (bin/restore-drill.sh runs it). Local stack only, fictional data only.
//   DRILL_PHASE=seed    the acceptance scenario through the importer, a signed original linked as
//                       evidence, a holder linked to a login; checks each holder before and after
//                       each event; writes the snapshot to $DRILL_DIR/snapshot.json
//   (the script then dumps the database, backs up the buckets, wipes both and restores them)
//   DRILL_PHASE=verify  the same snapshot from the restored stack, every stored file hashed again,
//                       the same import again (refused, then a fresh export that adds nothing),
//                       and the next operation gets the next number
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RegisterPayload } from "@/lib/register/import/payload";
import { syntheticPayload } from "@/lib/register/import/synthetic-payload";
import { randomUUID } from "node:crypto";
import { PASSWORD, serviceClient } from "../isolation/helpers";
import { actor, db, newCompany } from "../isolation/register-helpers";
import { snapshot, type DrillPeople, type Snapshot } from "./snapshot";

const PHASE = process.env.DRILL_PHASE;
const DIR = process.env.DRILL_DIR ?? "";
const imp = () => import("@/lib/register/import/import.server");
const fakePdf = (text: string) => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n%%EOF\n`);

describe.runIf(PHASE === "seed")("restore drill: before the backup", () => {
  it("builds the acceptance scenario through the importer", async () => {
    const company = await newCompany("Restore Drill SAS");
    const svc = serviceClient();
    // The drill's own fictional logins: the seed personas keep their seed memberships only.
    const tag = randomUUID().slice(0, 8);
    const people: DrillPeople = { admin: `drill-admin-${tag}@fictional.test`, holder: `drill-holder-${tag}@fictional.test` };
    const ids: Record<string, string> = {};
    for (const [key, role] of [["admin", "owner"], ["holder", "holder"]] as const) {
      const email = people[key];
      const u = await svc.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
      if (u.error) throw u.error;
      ids[key] = u.data.user.id;
      const prof = await svc.from("profiles").insert({ id: u.data.user.id, email, full_name: `Drill ${key} (fictional)`, role: "user" });
      if (prof.error) throw prof.error;
      const r = await svc.from("company_members").insert({ company_id: company, user_id: u.data.user.id, role, email, full_name: `Drill ${key} (fictional)`, status: "active", updated_by: "test", changed_via: "test", change_reason: "Restore drill" });
      if (r.error) throw r.error;
    }
    const d = await db(company);
    // A label unique to this drill: the payload's hash must not collide with an earlier run's.
    const payload = RegisterPayload.parse(syntheticPayload({ label: `drill ${tag}` }));
    writeFileSync(join(DIR, "payload.json"), JSON.stringify(payload));
    const { stagePayload, reviewBatch, publishBatch } = await imp();
    const { batch_id } = await stagePayload(d, payload, actor);
    expect((await reviewBatch(d, batch_id)).plan!.problems).toEqual([]);
    const result = await publishBatch(d, batch_id, actor);
    expect(result.created.operations).toBe(4);

    // Ana Fictive's account is linked to the drill holder's login, to check permissions after.
    const { data: ana } = await d.from("shareholder_accounts").select("id").eq("source_key", d.blindKey("shareholder_accounts", "source_id", "demo:holder:H-001")).single();
    await d.from("shareholder_accounts").update({ user_id: ids.holder, updated_by: "test", changed_via: "test", change_reason: "Restore drill" }).eq("id", ana!.id);

    const { storeDocument } = await import("@/lib/documents.server");
    const { linkEvidence } = await import("@/lib/register/reports.server");
    const doc = await storeDocument(d, { bytes: fakePdf("Bulletin de souscription (fictif)"), fileName: "bulletin-fictif.pdf", title: "Bulletin de souscription (fictif)", folder: "register", createdBy: actor.actor, via: "test" });
    const { data: op1 } = await svc.from("register_operations").select("id").eq("company_id", company).eq("operation_number", 1).single();
    await linkEvidence(d, { entity: "operation", entity_id: op1!.id, document_id: doc.id, role: "signed_original", signed_on: "2024-02-01", signers: "Ana Fictive", signature_method: "electronic_advanced" }, actor);

    const s = await snapshot(company, people);
    // Each holder before and after each event.
    expect(s.operations.map((o) => [o.number, o.kind, o.before, o.after])).toEqual([
      [1, "issuance", {}, { "demo:holder:H-001|AO": 100 }],
      [2, "issuance", { "demo:holder:H-001|AO": 100 }, { "demo:holder:H-001|AO": 100, "demo:holder:H-002|BSA-AIR-24": 1 }],
      [3, "split", { "demo:holder:H-001|AO": 100, "demo:holder:H-002|BSA-AIR-24": 1 }, { "demo:holder:H-001|AO": 200, "demo:holder:H-002|BSA-AIR-24": 1 }],
      [4, "conversion", { "demo:holder:H-001|AO": 200, "demo:holder:H-002|BSA-AIR-24": 1 }, { "demo:holder:H-001|AO": 200, "demo:holder:H-002|ADP-A": 30 }],
    ]);
    // 270: the split adjusted the BSPCE's parity (decision 3).
    expect(s.totals).toMatchObject({ issued: 230, fully_diluted: 270, classes: { AO: 200, "ADP-A": 30 } });
    expect(s.documents.length).toBe(2); // the signed original and the kept import file
    for (const doc of s.documents) expect(doc.stored).toBe(doc.recorded);
    expect(s.visible.holder).toMatchObject({ shareholder_accounts: 1, register_evidence: 0, register_import_batches: 0 });
    expect(s.visible["other company admin"]).toEqual({ shareholder_accounts: 0, register_operations: 0, register_lines: 0, register_evidence: 0, register_import_batches: 0, documents: 0 });
    writeFileSync(join(DIR, "snapshot.json"), JSON.stringify({ company, people, snapshot: s }, null, 2));
  });
});

describe.runIf(PHASE === "verify")("restore drill: after the restore", () => {
  const saved = () => JSON.parse(readFileSync(join(DIR, "snapshot.json"), "utf8")) as { company: string; people: DrillPeople; snapshot: Snapshot };

  it("has the same operations, numbers, balances, documents, hashes and permissions", async () => {
    const { company, people, snapshot: before } = saved();
    expect(await snapshot(company, people)).toEqual(before);
  });

  it("finds every stored file intact", async () => {
    const { company, snapshot: before } = saved();
    const { verifyEvidence } = await import("@/lib/register/reports.server");
    expect(await verifyEvidence(await db(company))).toEqual({ checked: before.documents.length, ok: before.documents.length, mismatched: [] });
  });

  it("refuses the same payload again, and a fresh export of the same history adds nothing", async () => {
    const { company, people, snapshot: before } = saved();
    const d = await db(company);
    const { stagePayload, publishBatch } = await imp();
    const same = RegisterPayload.parse(JSON.parse(readFileSync(join(DIR, "payload.json"), "utf8")));
    await expect(stagePayload(d, same, actor)).rejects.toMatchObject({ status: 409 });
    const { batch_id } = await stagePayload(d, { ...same, label: `${same.label} (second export)` }, actor);
    const r = await publishBatch(d, batch_id, actor);
    expect(r.created.operations ?? 0).toBe(0);
    const after = await snapshot(company, people);
    expect(after.operations).toEqual(before.operations);
    expect(after.totals).toEqual(before.totals);
  });

  it("records the next transaction with the next number", async () => {
    const { company } = saved();
    const d = await db(company);
    const { data: accts } = await d.from("shareholder_accounts").select("id, source_id");
    const { data: ao } = await d.from("security_classes").select("id").eq("code_key", d.blindKey("security_classes", "code", "AO")).single();
    const from = accts!.find((a) => a.source_id === "demo:holder:H-001")!.id;
    const to = accts!.find((a) => a.source_id === "demo:holder:H-002")!.id;
    const { postOperation } = await import("@/lib/register/ledger.server");
    const op = await postOperation(d, { kind: "transfer", effective_date: "2024-06-01", from_account_id: from, to_account_id: to, security_class_id: ao!.id, quantity: 10 }, { ...actor, reason: "Transfer order of 2024-06-01 (fictional)" });
    expect(op.operation_number).toBe(5);
  });
});
