import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ChevronLeft, ChevronRight, FileText } from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { CompanyBrandProvider } from "@/components/company-brand";
import { Card } from "@/components/ui/card";
import { brandFor } from "@/lib/brand.server";
import { addMonthsUTC, parseDateOnly, toDateOnly } from "@/lib/calculations";
import { formatDateOnly } from "@/lib/date-only";
import { INSTRUMENT_LABELS } from "@/lib/instruments";
import type { PlanDocument, PlanHolder, PlanMovement } from "@/lib/register/plans";
import { loadPlanDetail } from "@/lib/register/plans.server";
import { pageContext, viewerFor } from "@/lib/viewer.server";
import { planFormat } from "../format";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MOVEMENT: Record<PlanMovement["kind"], string> = { grant: "Grant", return: "Returned", forfeit: "Forfeited", exercise: "Exercised" };

/** A grant's vesting ends when its schedule does, or on the recorded end date when that comes first. */
function vestingEnd(v: NonNullable<PlanMovement["vesting"]>): string {
  const scheduled = toDateOnly(addMonthsUTC(parseDateOnly(v.start), v.totalMonths));
  return v.end && v.end < scheduled ? v.end : scheduled;
}

function Documents({ documents }: { documents: PlanDocument[] }) {
  return (
    <>
      <p className="mb-1 text-xs text-muted-foreground">Documents</p>
      <ul>
        {documents.map((d) => (
          <li key={d.id}>
            <a href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer" className="-mx-2 flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] hover:bg-muted">
              <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">{d.title}</span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

export default async function AdminPlanPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const path = `/admin/plans/${id}`;
  const ctx = await pageContext(path);
  if (!ctx.adminRole) redirect("/dashboard");
  if (ctx.mfaRequired) redirect(`/mfa?next=${encodeURIComponent(path)}`);
  if (!UUID.test(id)) notFound();

  // Computed here, server-side, through the company-scoped client: a plan of another company is not found.
  const detail = await loadPlanDetail(ctx, id);
  if (!detail) notFound();
  const { plan, holders } = detail;
  const brand = brandFor(ctx);
  const f = planFormat(brand);
  const date = (d: string) => formatDateOnly(d, f.locale);

  const tiles = [
    { label: "Authorized", value: f.qty(plan.authorized) },
    { label: "Granted", value: f.qty(plan.granted) },
    { label: "Outstanding", value: f.qty(plan.outstanding) },
    { label: "Available", value: f.available(plan) },
    { label: "Exercise price", value: f.price(plan.exercisePrice) },
  ];
  const current = holders.filter((h) => h.held > 0);
  const former = holders.filter((h) => h.held <= 0);
  const th = "pb-1.5 pl-3 text-right font-normal";

  // One row per holder; their movements and documents show when the row is opened.
  const rows = (list: PlanHolder[]) => (
    <Card className="divide-y divide-line">
      {list.map((h) => (
        <details key={h.accountId} className="group">
          <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 text-sm hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
            <span className="min-w-0 flex-1 truncate font-medium">{h.name}</span>
            {h.held > 0 && (
              <dl className="flex gap-4 text-[13px] tabular-nums">
                <div className="flex gap-1.5">
                  <dt className="text-muted-foreground">Held</dt>
                  <dd>{f.number(h.held)}</dd>
                </div>
                {h.vested !== null && (
                  <div className="flex gap-1.5">
                    <dt className="text-muted-foreground">Vested</dt>
                    <dd>{f.number(h.vested)}</dd>
                  </div>
                )}
              </dl>
            )}
          </summary>
          <div className="px-4 pb-4 pl-11">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[460px] border-collapse text-[13px]">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="pb-1.5 font-normal">Date</th>
                    <th className="pb-1.5 pl-3 font-normal">Movement</th>
                    <th className={th}>Rights</th>
                    <th className={th}>Vesting start</th>
                    <th className={th}>Vesting end</th>
                  </tr>
                </thead>
                <tbody>
                  {h.movements.map((m, i) => (
                    <tr key={i} className="border-t border-line whitespace-nowrap">
                      <td className="py-[7px]">{date(m.date)}</td>
                      <td className="py-[7px] pl-3">{m.kind === "grant" && m.quantity < 0 ? "Correction" : MOVEMENT[m.kind]}</td>
                      <td className="py-[7px] pl-3 text-right tabular-nums">
                        {m.quantity > 0 ? "+" : "−"}
                        {f.number(Math.abs(m.quantity))}
                      </td>
                      <td className="py-[7px] pl-3 text-right text-muted-foreground">{m.vesting ? date(m.vesting.start) : ""}</td>
                      <td className="py-[7px] pl-3 text-right text-muted-foreground">{m.vesting ? date(vestingEnd(m.vesting)) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {h.documents.length > 0 && (
              <div className="mt-3">
                <Documents documents={h.documents} />
              </div>
            )}
          </div>
        </details>
      ))}
    </Card>
  );

  return (
    <CompanyBrandProvider brand={brand}>
      <AdminShell user={ctx.user} profile={viewerFor(ctx)} active="plans">
        <Link href="/admin/plans" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ChevronLeft className="h-4 w-4" />
          Share plans
        </Link>
        <h2 className="text-lg font-semibold tracking-tight">{plan.name}</h2>
        <p className="mb-4 mt-1 text-sm text-muted-foreground">{plan.kind ? INSTRUMENT_LABELS[plan.kind] : ""}</p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {tiles.map((t) => (
            <div key={t.label} className="flex flex-col-reverse rounded-lg border border-border/50 bg-card/50 p-3 text-center">
              <p className="text-xs text-muted-foreground">{t.label}</p>
              <p className="text-xl font-semibold text-primary tabular-nums">{t.value}</p>
            </div>
          ))}
        </div>
        {detail.documents.length > 0 && (
          <details className="mt-4">
            <summary className="cursor-pointer text-sm font-medium tracking-tight">Documents</summary>
            <Card className="mt-2 p-4">
              <Documents documents={detail.documents} />
            </Card>
          </details>
        )}
        {holders.length === 0 && <Card className="mt-6 p-6 text-sm text-muted-foreground">No grants yet.</Card>}
        {current.length > 0 && (
          <section className="mt-6">
            <h3 className="mb-2 text-sm font-medium tracking-tight">Holders</h3>
            {rows(current)}
          </section>
        )}
        {former.length > 0 && (
          <section className="mt-6">
            <h3 className="mb-2 text-sm font-medium tracking-tight">Former holders</h3>
            {rows(former)}
          </section>
        )}
      </AdminShell>
    </CompanyBrandProvider>
  );
}
