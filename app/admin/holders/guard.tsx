import { redirect } from "next/navigation";
import Link from "next/link";
import type { ReactNode } from "react";
import { AdminShell } from "@/components/admin/admin-shell";
import { CompanyBrandProvider } from "@/components/company-brand";
import { brandFor } from "@/lib/brand.server";
import { cn } from "@/lib/cn";
import type { CompanyContext } from "@/lib/tenant";
import { pageContext, viewerFor } from "@/lib/viewer.server";

/** Same guard as /admin: owners and admins, with their second factor done when the company requires it. */
export async function holdersContext(path: string): Promise<CompanyContext> {
  const ctx = await pageContext(path);
  if (!ctx.adminRole) redirect("/dashboard");
  if (ctx.mfaRequired) redirect(`/mfa?next=${encodeURIComponent(path)}`);
  return ctx;
}

export function HoldersShell({ ctx, tab, action, children }: { ctx: CompanyContext; tab?: "people" | "access"; action?: ReactNode; children: ReactNode }) {
  const link = (active: boolean) => cn("border-b-2 pb-2 text-sm font-medium", active ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground");
  return (
    <CompanyBrandProvider brand={brandFor(ctx)}>
      <AdminShell user={ctx.user} profile={viewerFor(ctx)} active="holders">
        {tab && (
          <div className="mb-4 flex min-h-10 items-end justify-between gap-4 border-b border-line">
            <nav aria-label="Holders" className="-mb-px flex gap-5">
              <Link href="/admin/holders" aria-current={tab === "people" ? "page" : undefined} className={link(tab === "people")}>
                People
              </Link>
              <Link href="/admin/holders/access" aria-current={tab === "access" ? "page" : undefined} className={link(tab === "access")}>
                Access
              </Link>
            </nav>
            <div className="pb-2">{action}</div>
          </div>
        )}
        {children}
      </AdminShell>
    </CompanyBrandProvider>
  );
}
