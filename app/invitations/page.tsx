import { redirect } from "next/navigation";
import { getSessionUser, invitationsOf, isHostedMode, membershipsOf } from "@/lib/tenant";
import { safeNext } from "@/lib/auth-redirect";
import { INVITATION_WARNING } from "@/lib/invitations.server";
import { InvitationCards } from "./invitation-cards";

export const dynamic = "force-dynamic";

// Shown before anything else to someone a company added (hosted): one card per invitation, with
// Accept and Decline. Until they accept, that company shows them nothing (company_members.status).
export default async function InvitationsPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const session = await getSessionUser();
  if (!session) redirect("/login?next=%2Finvitations");
  const invitations = await invitationsOf(session.user.id);
  const next = safeNext((await searchParams).next);
  if (invitations.length === 0) {
    const memberships = await membershipsOf(session.user.id);
    redirect(memberships.length > 0 ? next : isHostedMode() ? "/onboarding" : "/login");
  }

  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-4">
        <h1 className="font-display text-2xl font-semibold">{invitations.length === 1 ? "You have an invitation" : "You have invitations"}</h1>
        <InvitationCards
          warning={INVITATION_WARNING}
          invitations={invitations.map((i) => ({ companyId: i.companyId, companyName: i.companyName, inviterEmail: i.inviterEmail }))}
        />
        <p className="text-center text-xs text-muted-foreground">
          Signed in as {session.user.email}.{" "}
          <a href="/logout" className="hover:underline">
            Sign out
          </a>
        </p>
      </div>
    </main>
  );
}
