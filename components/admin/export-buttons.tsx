"use client";

import { Download } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";

// Plain links: the browser downloads the file the route names (Content-Disposition). The routes
// check the admin session and record each export in the audit log.
export function ExportButtons() {
  return (
    <div className="flex items-center gap-2">
      <a
        href="/api/admin/export/cap-table.csv"
        className={buttonVariants({ variant: "outline", size: "sm" })}
        title="One row per active grant, with vested, exercised and remaining shares today"
      >
        <Download className="h-4 w-4 mr-2" />
        Export CSV
      </a>
      <a
        href="/api/admin/export/holders.csv"
        className={buttonVariants({ variant: "ghost", size: "sm" })}
        title="One row per person, with the totals of their active grants"
      >
        Holders CSV
      </a>
    </div>
  );
}
