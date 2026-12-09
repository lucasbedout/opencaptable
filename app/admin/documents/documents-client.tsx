"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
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
    <>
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
    </>
  );
}
