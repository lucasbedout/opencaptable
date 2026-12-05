import { redirect } from "next/navigation";
import { getUserWithProfile } from "@/lib/supabase/server";
import { getCompanyFacts } from "@/lib/company-facts.server";
import { AdminClient } from "./admin-client";

export default async function AdminPage() {
  const { user, profile } = await getUserWithProfile();

  if (!user) {
    redirect("/login");
  }

  if (profile?.role !== "admin") {
    redirect("/dashboard");
  }

  // Company figures are loaded here, server-side, and passed down: the client bundle holds none.
  const facts = await getCompanyFacts();
  return <AdminClient user={user} profile={profile} facts={facts} />;
}
