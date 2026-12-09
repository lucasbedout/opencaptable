"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { User } from "@supabase/supabase-js";
import { Settings, ChevronLeft, HelpCircle, Inbox } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { UserMenu, type Viewer } from "@/components/auth/user-menu";
import { Button } from "@/components/ui/button";
import { useBrand } from "@/components/company-brand";
import { isAdminTab, type AdminSection, type AdminTab } from "@/lib/admin-sections";
import { cn } from "@/lib/cn";

const MENU: { section: AdminSection; label: string; href?: string }[] = [
  { section: "people", label: "People & grants" },
  { section: "changes", label: "Drafted changes" },
  { section: "register", label: "Register" },
  { section: "documents", label: "Documents", href: "/admin/documents" },
  { section: "plans", label: "Plans", href: "/admin/plans" },
  { section: "activity", label: "Activity" },
  { section: "webhooks", label: "Webhooks" },
  { section: "company", label: "Company" },
];

interface AdminShellProps {
  user: User;
  profile: Viewer | null;
  active: AdminSection;
  /** Given by /admin, which switches its tabs in place; other pages link back to /admin?tab=. */
  onSelect?: (tab: AdminTab) => void;
  pendingCount?: number;
  children: ReactNode;
}

/** The admin header and menu, shared by /admin and the sections that have their own pages. */
export function AdminShell({ user, profile, active, onSelect, pendingCount = 0, children }: AdminShellProps) {
  const brand = useBrand();
  const item = (isActive: boolean) =>
    cn(
      "inline-flex items-center justify-center whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/50",
      isActive ? "bg-background text-foreground shadow-sm ring-1 ring-surface-ring" : "hover:text-foreground",
    );

  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto max-w-5xl px-4 py-8">
        <div className="mb-8">
          <Link href="/dashboard" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground mb-4">
            <ChevronLeft className="h-4 w-4" />
            Back to Dashboard
          </Link>
          <div className="flex items-center justify-between">
            <div>
              <h1 className="font-display text-2xl font-bold text-foreground flex items-center gap-2">
                <Settings className="h-6 w-6" />
                Admin Backoffice
              </h1>
              <p className="text-muted-foreground text-sm mt-1">People, grants, documents and every change, with who made it and how</p>
            </div>
            <div className="flex items-center gap-2">
              <ThemeToggle />
              <Link href={brand.helpUrl}>
                <Button variant="outline">
                  <HelpCircle className="h-4 w-4 mr-2" />
                  Help Center
                </Button>
              </Link>
              <UserMenu user={user} profile={profile} />
            </div>
          </div>
        </div>

        <div className="mb-6 max-w-full overflow-x-auto">
          <nav
            aria-label="Admin"
            className="inline-flex h-9 items-center justify-center rounded-xl bg-neutral-5 p-1 text-muted-foreground ring-1 ring-inset ring-neutral-alpha-5"
          >
            {MENU.map(({ section, label, href }) => {
              const isActive = section === active;
              const content = (
                <>
                  {section === "changes" && <Inbox className="h-3.5 w-3.5 mr-1.5" />}
                  {label}
                  {section === "changes" && pendingCount > 0 ? ` (${pendingCount})` : ""}
                </>
              );
              if (!href && onSelect && isAdminTab(section)) {
                return (
                  <button key={section} type="button" aria-current={isActive ? "page" : undefined} className={item(isActive)} onClick={() => onSelect(section)}>
                    {content}
                  </button>
                );
              }
              return (
                <Link key={section} href={href ?? `/admin?tab=${section}`} aria-current={isActive ? "page" : undefined} className={item(isActive)}>
                  {content}
                </Link>
              );
            })}
          </nav>
        </div>

        {children}
      </div>
    </main>
  );
}
