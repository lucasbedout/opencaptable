"use client";

import { InfoHint } from "@/components/ui/info-hint";
import { FileText } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FOLDER_LABELS } from "@/lib/documents";
import type { DocumentFolder } from "@/lib/database.types";
import { useBrand } from "@/components/company-brand";
import { formatTimestamp } from "@/lib/date-only";

export interface HolderDocument {
  id: string;
  title: string;
  folder: DocumentFolder;
  created_at: string;
}

/** Documents linked to the signed-in holder's own grants and profile. Opens via a 2-minute link. */
export function YourDocuments({ documents }: { documents: HolderDocument[] }) {
  const { locale } = useBrand();
  if (documents.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">Your documents <InfoHint text="Only you and the admins can open them." /></CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-border">
          {documents.map((d) => (
            <li key={d.id} className="py-2.5 flex items-center gap-3">
              <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
              <a href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer" className="flex-1 text-sm font-medium hover:underline">
                {d.title}
              </a>
              <span className="text-xs text-muted-foreground">{FOLDER_LABELS[d.folder]}</span>
              <span className="text-xs text-muted-foreground">{formatTimestamp(d.created_at, locale)}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
