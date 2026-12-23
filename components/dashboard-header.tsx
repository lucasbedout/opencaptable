"use client";

import Link from "next/link";
import type { User } from "@supabase/supabase-js";
import { HelpCircle, Link as LinkIcon } from "lucide-react";
import { UserMenu, type Viewer } from "@/components/auth/user-menu";
import { BrandMark } from "@/components/brand-mark";
import { useBrand } from "@/components/company-brand";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";

export function DashboardHeader({ user, profile, isFromUrl }: { user: User | null; profile: Viewer | null; isFromUrl: boolean }) {
  const brand = useBrand();
  return (
    <header className="sticky top-0 z-50 bg-background/80 backdrop-blur-lg border-b border-border/50">
      <div className="container mx-auto px-4 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <BrandMark size={28} />
            <div>
              <h1 className="text-sm font-medium text-foreground">{brand.companyShortName} Equity</h1>
              <p className="text-xs text-muted-foreground">{brand.companyName}</p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            <Link href={brand.helpUrl}>
              <Button variant="ghost" size="sm">
                <HelpCircle className="h-3.5 w-3.5 mr-1.5" />
                Help
              </Button>
            </Link>
            {isFromUrl ? (
              <div className="flex items-center gap-2 ml-2 px-2 py-1 rounded-md bg-primary/10 text-primary text-xs">
                <LinkIcon className="h-3 w-3" />
                <span>Shared View</span>
              </div>
            ) : (
              user && <UserMenu user={user} profile={profile} />
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
