"use client";

// The two dialogs that write a holder's grants: a new grant, and the signed document of a grant.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useBrand } from "@/components/company-brand";
import { todayLocalDateOnly } from "@/lib/date-only";
import type { GrantDocument } from "@/lib/register/holder-equity";
import type { GrantPlan, HoldersPage } from "@/lib/register/holder-equity.server";
import { postJson, uploadDocument } from "@/lib/upload-document";

const URL = "/api/admin/register/holders";
const select = "flex h-8 w-full rounded-xl border border-control-edge bg-background px-3 text-sm text-foreground hover:border-control-edge-strong focus-visible:border-focus focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/40";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

/** Files the letter under the person (admins only), then the caller links it to the grant, which shares it with them. */
const fileLetter = (file: File, accountId: string) => uploadDocument(file, { folder: "grant_letters", link: { shareholderAccountId: accountId } });

export function SignedDocumentButton({ accountId, lineId, grantedOn, documents }: { accountId: string; lineId: string; grantedOn: string; documents: GrantDocument[] }) {
  const router = useRouter();
  const today = todayLocalDateOnly();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [existing, setExisting] = useState("");
  const [signedOn, setSignedOn] = useState(grantedOn);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const documentId = existing || (await fileLetter(file!, accountId)).id;
      // If the link below fails, the letter is already filed: the next try picks it instead of uploading twice.
      setExisting(documentId);
      await postJson(URL, { action: "sign", lineId, documentId, signedOn });
      setOpen(false);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="outline" size="sm" className="mt-2" onClick={() => setOpen(true)}>
        Add signed document
      </Button>
      <ConfirmDialog open={open} title="Signed document" confirmLabel="Add" busy={busy} confirmDisabled={(!file && !existing) || !signedOn} onConfirm={save} onCancel={() => setOpen(false)}>
        <div className="space-y-4 p-0.5">
          {documents.length > 0 && (
            <Field label="Document">
              <select className={select} value={existing} onChange={(e) => setExisting(e.target.value)}>
                <option value="">Upload a file</option>
                {documents.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {!existing && (
            <Field label="File">
              <Input type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </Field>
          )}
          <Field label="Signed on">
            <Input type="date" value={signedOn} max={today} onChange={(e) => setSignedOn(e.target.value)} />
          </Field>
          {error && <p role="alert" className="text-status-danger-dark">{error}</p>}
        </div>
      </ConfirmDialog>
    </>
  );
}

export function NewGrantButton({ plans, accounts, defaultVesting, accountId }: Pick<HoldersPage, "plans" | "accounts" | "defaultVesting"> & { accountId?: string }) {
  const [open, setOpen] = useState(false);
  if (plans.length === 0 || accounts.length === 0) return null;
  return (
    <>
      <Button onClick={() => setOpen(true)}>New grant</Button>
      {/* Mounted when opened, so each grant starts empty and with its own request id. */}
      {open && <NewGrantDialog plans={plans} accounts={accounts} defaultVesting={defaultVesting} accountId={accountId} onClose={() => setOpen(false)} />}
    </>
  );
}

function NewGrantDialog({ plans, accounts, defaultVesting, accountId, onClose }: Pick<HoldersPage, "plans" | "accounts" | "defaultVesting"> & { accountId?: string; onClose: () => void }) {
  const router = useRouter();
  const { locale } = useBrand();
  const today = todayLocalDateOnly();
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [account, setAccount] = useState(accountId ?? "");
  const [pool, setPool] = useState<GrantPlan["id"]>((plans.find((p) => p.available > 0) ?? plans[0]).id);
  const [quantity, setQuantity] = useState("");
  const [grantedOn, setGrantedOn] = useState(today);
  const [start, setStart] = useState<string | null>(null);
  const [cliff, setCliff] = useState(defaultVesting ? String(defaultVesting.cliffMonths) : "");
  const [total, setTotal] = useState(defaultVesting ? String(defaultVesting.totalMonths) : "");
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [signedOn, setSignedOn] = useState<string | null>(null);

  // The vesting start and the signature follow the grant date until they are changed.
  const vestingStart = start ?? grantedOn;
  const signed = signedOn ?? (grantedOn > today ? today : grantedOn);
  const backdated = !!grantedOn && grantedOn < today;
  const available = plans.find((p) => p.id === pool)?.available ?? 0;
  const whole = (s: string) => /^\d+$/.test(s);
  const valid = account && whole(quantity) && Number(quantity) > 0 && grantedOn && vestingStart && whole(cliff) && whole(total) && Number(cliff) <= Number(total) && (!backdated || reason.trim()) && (!file || signed);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      let documentId = uploaded;
      if (file && !documentId) {
        documentId = (await fileLetter(file, account)).id;
        setUploaded(documentId);
      }
      await postJson(URL, {
        action: "grant",
        requestId,
        accountId: account,
        poolId: pool,
        quantity: Number(quantity),
        grantedOn,
        vestingStart,
        cliffMonths: Number(cliff),
        totalMonths: Number(total),
        document: documentId ? { documentId, signedOn: signed } : null,
        reason: backdated ? reason.trim() : undefined,
      });
      onClose();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog open title="New grant" confirmLabel="Grant" busy={busy} confirmDisabled={!valid} onConfirm={save} onCancel={onClose}>
      <div className="grid gap-4 p-0.5 sm:grid-cols-2">
        {!accountId && (
          <div className="sm:col-span-2">
            <Field label="Person">
              <select className={select} value={account} onChange={(e) => { setAccount(e.target.value); setUploaded(null); }}>
                <option value="">Choose</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}
        <Field label="Plan">
          <select className={select} value={pool} onChange={(e) => setPool(e.target.value)}>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={`Quantity, ${new Intl.NumberFormat(locale).format(available)} available`}>
          <Input inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value.trim())} />
        </Field>
        <Field label="Granted on">
          <Input type="date" value={grantedOn} max={today} onChange={(e) => setGrantedOn(e.target.value)} />
        </Field>
        <Field label="Vesting start">
          <Input type="date" value={vestingStart} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="Vesting, months">
          <Input inputMode="numeric" value={total} onChange={(e) => setTotal(e.target.value.trim())} />
        </Field>
        <Field label="Cliff, months">
          <Input inputMode="numeric" value={cliff} onChange={(e) => setCliff(e.target.value.trim())} />
        </Field>
        {backdated && (
          <div className="sm:col-span-2">
            <Field label="Reason for the past date">
              <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
            </Field>
          </div>
        )}
        <Field label="Signed document (optional)">
          <Input type="file" accept="application/pdf" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setUploaded(null); }} />
        </Field>
        {file && (
          <Field label="Signed on">
            <Input type="date" value={signed} max={today} onChange={(e) => setSignedOn(e.target.value)} />
          </Field>
        )}
        {error && <p role="alert" className="text-status-danger-dark sm:col-span-2">{error}</p>}
      </div>
    </ConfirmDialog>
  );
}
