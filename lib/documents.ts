import type { DocumentFolder } from "@/lib/database.types";

// Client-safe document constants (no figures, no names).

export const DOCUMENT_FOLDERS = ["bylaws", "meetings", "plans", "grant_letters", "register", "fundraising", "import_source", "other"] as const satisfies readonly DocumentFolder[];

export const FOLDER_LABELS: Record<DocumentFolder, string> = {
  bylaws: "Statuts",
  meetings: "AG & PV",
  plans: "Plans (BSPCE / BSA)",
  grant_letters: "Lettres d'attribution",
  register: "Registre",
  fundraising: "Levées",
  import_source: "Import files",
  other: "Other",
};

export const FOLDER_HINTS: Record<DocumentFolder, string> = {
  bylaws: "Articles of association and their amendments",
  meetings: "Shareholder and board meetings, minutes (procès-verbaux)",
  plans: "Equity plan rules approved by the shareholders",
  grant_letters: "One holder's grant or subscription letter",
  register: "Share register and register of securities movements",
  fundraising: "Term sheets, subscription forms, shareholder agreements",
  import_source: "Files uploaded to import the cap table. Admins only, never shown to holders",
  other: "Anything else",
};

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
