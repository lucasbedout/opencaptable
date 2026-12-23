/** The admin sections held in /admin's own state. */
export const ADMIN_TABS = ["people", "changes", "register", "activity", "webhooks", "company"] as const;
export type AdminTab = (typeof ADMIN_TABS)[number];
/** Every entry of the admin menu: the tabs above, plus the sections that have their own pages. */
export type AdminSection = AdminTab | "holders" | "documents" | "plans";

export function isAdminTab(value: unknown): value is AdminTab {
  return typeof value === "string" && (ADMIN_TABS as readonly string[]).includes(value);
}
