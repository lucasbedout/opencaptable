"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DocumentsPanel } from "@/components/admin/documents-panel";
import { DocumentsByPersonView } from "@/components/admin/documents-by-person";
import type { DocumentsByPerson } from "@/lib/documents-by-person";
import type { LinkTargets } from "@/lib/documents-by-person.server";

type View = "person" | "folder";

export function DocumentsClient({ byPerson, targets, isOwner }: { byPerson: DocumentsByPerson; targets: LinkTargets; isOwner: boolean }) {
  const router = useRouter();
  const [view, setView] = useState<View>("person");

  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto max-w-5xl px-4 py-8">
        <Link href="/admin" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ChevronLeft className="h-4 w-4" />
          Admin
        </Link>
        <h1 className="mb-3 text-lg font-semibold tracking-tight">Documents</h1>
        <Tabs value={view} onValueChange={(v) => setView(v as View)} className="mb-3">
          <TabsList>
            <TabsTrigger value="person">By person</TabsTrigger>
            <TabsTrigger value="folder">By folder</TabsTrigger>
          </TabsList>
        </Tabs>
        {view === "person" ? (
          <DocumentsByPersonView data={byPerson} />
        ) : (
          <DocumentsPanel
            members={targets.members}
            allocations={targets.allocations}
            accounts={targets.accounts}
            isOwner={isOwner}
            // The by-person view is rendered from the server: reload it after a change here.
            onChanged={() => router.refresh()}
          />
        )}
      </div>
    </main>
  );
}
