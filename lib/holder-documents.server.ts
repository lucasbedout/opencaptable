import "server-only";
import { createClient } from "@/lib/supabase/server";
import { codecFrom } from "@/lib/field-codec.server";
import type { HolderDocument } from "@/components/your-documents";

/**
 * Documents of the active company linked to this user's own grants or profile, current versions only,
 * never archived ones. Uses the user's
 * own session, so RLS applies on top of the explicit filter. An admin's own dashboard also shows
 * only their own documents, never the whole store.
 */
export async function getHolderDocuments(companyId: string, userId: string): Promise<HolderDocument[]> {
  const supabase = await createClient();
  const { data: grants } = await supabase.from("allocations").select("id").eq("company_id", companyId).eq("user_id", userId);
  const grantIds = (grants ?? []).map((g) => g.id);
  const filters = [`profile_id.eq.${userId}`, ...grantIds.map((id) => `allocation_id.eq.${id}`)];
  const { data: links } = await supabase
    .from("document_links")
    .select("document_id")
    .eq("company_id", companyId)
    .is("removed_at", null)
    .or(filters.join(","));
  const ids = [...new Set((links ?? []).map((l) => l.document_id))];
  if (ids.length === 0) return [];
  // Titles are encrypted: read through the field codec of this company.
  const { data: docs } = await codecFrom(supabase, companyId)
    .from("documents")
    .select("id, title, folder, created_at")
    .eq("company_id", companyId)
    .in("id", ids)
    .is("superseded_at", null)
    .is("archived_at", null)
    .order("created_at", { ascending: false });
  return (docs ?? []) as HolderDocument[];
}
