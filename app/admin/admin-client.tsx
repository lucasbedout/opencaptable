"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { Settings, ChevronLeft, HelpCircle, Users, Shield, ShieldCheck, Loader2, TrendingUp, Plus, Trash2, UserPlus, Inbox } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { UserMenu } from "@/components/auth/user-menu";
import { InviteCard } from "@/components/admin/invite-card";
import { ResetMfaButton } from "@/components/admin/reset-mfa-button";
import type { User } from "@supabase/supabase-js";
import type { Viewer } from "@/components/auth/user-menu";

interface MemberRow {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url?: string | null;
  role: "owner" | "admin" | "holder";
  /** invited: has not accepted yet (sees nothing of the company). declined: refused, kept for its equity history. */
  status?: "invited" | "active" | "declined";
  created_at?: string;
  /** Set when every active grant of the person carries a departure date. */
  departure?: { terminationDate: string; status: "left" | "leaving" } | null;
}
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { CompanyFacts } from "@/lib/company-facts";
import { ExportOcfButton } from "@/components/admin/export-ocf-button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChangesPanel } from "@/components/admin/changes-panel";
import { ActivityPanel } from "@/components/admin/activity-panel";
import { CompanyPanel } from "@/components/admin/company-panel";
import { ExportButtons } from "@/components/admin/export-buttons";
import { WebhooksPanel } from "@/components/admin/webhooks-panel";
import { RegisterPanel } from "@/components/admin/register-panel";
import { useBrand } from "@/components/company-brand";
import { allowedEmailDomains, domainsLabel } from "@/lib/auth-config";
import { formatAmount } from "@/lib/pending-exercise";
import { formatDateOnly, todayLocalDateOnly } from "@/lib/date-only";
import type { PoolUsage } from "@/lib/company-facts-pool";
import type { GrantRegisterWarnings } from "@/components/admin/company-panel";
import { strikeTiersConfigured, tierStrikeFor } from "@/lib/vesting-defaults";
import { strikeInputError } from "@/lib/strike-input";
import { preselectedVesting, templateForTerms } from "@/lib/vesting-templates";
import type { VestingApi } from "@/lib/vesting";
import { VestingFields, vestingChoiceError, vestingRequestBody, type VestingChoice } from "@/components/admin/vesting-fields";

interface AdminClientProps {
  user: User;
  profile: Viewer | null;
  /** Loaded server-side (app/admin/page.tsx); no company figures live in this client bundle. */
  facts: CompanyFacts;
  /** Owners manage agent tokens and the company LLM key. */
  isOwner?: boolean;
}

type AdminTab = "people" | "changes" | "register" | "activity" | "webhooks" | "company";

interface AdminAllocation {
  id: string;
  userId: string;
  grantDate: string;
  shares: number;
  equityType: "BSPCE" | "BSA" | "SO";
  strikePrice: number;
  status: "signed" | "promised";
  grantReference: string | null;
  pendingExerciseShares: number;
  pendingExerciseDate: string | null;
  pendingExerciseNote: string | null;
  pendingExerciseAmount: number;
  terminationDate: string | null;
  /** Null when the grant's vesting is not recorded. */
  vestedShares: number | null;
  vesting: VestingApi;
  exercisedShares: number;
  lapsedShares: number;
  forfeitedShares: number;
  remainingShares: number;
  user: {
    id: string;
    email: string;
    fullName: string | null;
  } | null;
}

export function AdminClient({ user, profile, facts, isOwner = false }: AdminClientProps) {
  const brand = useBrand();
  const router = useRouter();
  const [tab, setTab] = useState<AdminTab>("people");
  const [pendingCount, setPendingCount] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [membersLoading, setMembersLoading] = useState(true);
  const [updatingMember, setUpdatingMember] = useState<string | null>(null);
  const [allocations, setAllocations] = useState<AdminAllocation[]>([]);
  const [allocationsLoading, setAllocationsLoading] = useState(true);
  const [pool, setPool] = useState<PoolUsage | null>(null);
  const [registerLinks, setRegisterLinks] = useState<GrantRegisterWarnings | null>(null);

  // Add allocation form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [addingAllocation, setAddingAllocation] = useState(false);
  const [newAllocation, setNewAllocation] = useState({
    userId: "",
    grantDate: "",
    shares: "",
    equityType: "BSA" as "BSPCE" | "BSA" | "SO",
    // Prefilled from the company's strike tier for the grant date (company_facts). Never a
    // hard-coded default, never 0.
    strikePrice: "",
    status: "signed" as "signed" | "promised",
    grantReference: "",
  });
  const [deletingAllocationId, setDeletingAllocationId] = useState<string | null>(null);
  // True once the admin typed a strike: a later grant date change no longer overwrites it.
  const [strikeEdited, setStrikeEdited] = useState(false);
  // Show the strike error once the admin typed a strike or tried to submit.
  const [strikeTouched, setStrikeTouched] = useState(false);
  const allocationStrikeError = strikeTouched ? strikeInputError(newAllocation.strikePrice, newAllocation.grantDate, facts) : null;
  const hasStrikeTiers = strikeTiersConfigured(facts);
  // Vesting: the company's recorded default is preselected, else the standard template.
  const initialVesting = (): VestingChoice => preselectedVesting(facts.defaultVesting);
  const [allocationVesting, setAllocationVesting] = useState<VestingChoice>(initialVesting);
  const [memberVesting, setMemberVesting] = useState<VestingChoice>(initialVesting);
  // "Set vesting" dialog for one existing grant.
  const [vestingEdit, setVestingEdit] = useState<{ id: string; label: string; choice: VestingChoice } | null>(null);
  const [vestingSaving, setVestingSaving] = useState(false);
  const [vestingError, setVestingError] = useState<string | null>(null);
  const withoutVesting = allocations.filter((a) => !a.vesting?.recorded);

  // Add member form state
  const [showAddMemberForm, setShowAddMemberForm] = useState(false);
  const [addingMember, setAddingMember] = useState(false);
  const [addMemberError, setAddMemberError] = useState<string | null>(null);
  const [addMemberSuccess, setAddMemberSuccess] = useState<string | null>(null);
  const [newMember, setNewMember] = useState({
    fullName: "",
    email: "",
    shares: "",
    vestingStartDate: todayLocalDateOnly(),
    strikePrice: tierStrikeFor(todayLocalDateOnly(), facts)?.toString() ?? "",
  });
  const [memberStrikeEdited, setMemberStrikeEdited] = useState(false);
  const [deletingMemberId, setDeletingMemberId] = useState<string | null>(null);
  const [togglingStatusId, setTogglingStatusId] = useState<string | null>(null);

  const fetchMembers = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/members");
      if (response.ok) {
        const data = await response.json();
        setMembers(data.members || []);
      }
    } catch (error) {
      console.error("Failed to fetch members:", error);
    } finally {
      setMembersLoading(false);
    }
  }, []);

  const fetchAllocations = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/allocations");
      if (response.ok) {
        const data = await response.json();
        setAllocations(data.allocations || []);
        setPool(data.pool ?? null);
        setRegisterLinks(data.registerLinks ?? null);
      }
    } catch (error) {
      console.error("Failed to fetch allocations:", error);
    } finally {
      setAllocationsLoading(false);
    }
  }, []);

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMember.fullName || !newMember.email || !newMember.shares || !newMember.vestingStartDate) return;
    const memberVestingError = vestingChoiceError(memberVesting);
    if (memberVestingError) {
      setAddMemberError(memberVestingError);
      return;
    }

    setAddingMember(true);
    setAddMemberError(null);
    setAddMemberSuccess(null);

    try {
      const response = await fetch("/api/admin/members", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: newMember.fullName,
          email: newMember.email,
          shares: parseInt(newMember.shares, 10),
          vestingStartDate: newMember.vestingStartDate,
          strikePrice: newMember.strikePrice.trim() === "" ? undefined : parseFloat(newMember.strikePrice),
          vesting: vestingRequestBody(memberVesting),
        }),
      });

      const data = await response.json();

      if (response.ok) {
        setAddMemberSuccess(
          `${newMember.fullName} added with ${newMember.shares} shares (${data.member?.grantReference || "BSA"})`
        );
        setNewMember({
          fullName: "",
          email: "",
          shares: "",
          vestingStartDate: todayLocalDateOnly(),
          strikePrice: tierStrikeFor(todayLocalDateOnly(), facts)?.toString() ?? "",
        });
        setMemberStrikeEdited(false);
        setMemberVesting(initialVesting());
        setShowAddMemberForm(false);
        fetchMembers();
        fetchAllocations();
        setTimeout(() => setAddMemberSuccess(null), 5000);
      } else if (response.status === 207) {
        // Partial success - user created but allocation failed
        setAddMemberError(data.error);
        fetchMembers();
      } else {
        setAddMemberError(data.error || "Failed to add member");
      }
    } catch (error) {
      console.error("Failed to add member:", error);
      setAddMemberError("Network error. Please try again.");
    } finally {
      setAddingMember(false);
    }
  };

  const handleDeleteMember = async (memberId: string, memberName: string) => {
    if (!confirm(`Delete ${memberName}? They lose access to this company. People with equity history cannot be removed.`)) return;

    setDeletingMemberId(memberId);
    try {
      const response = await fetch(`/api/admin/members?id=${memberId}`, {
        method: "DELETE",
      });

      if (response.ok) {
        fetchMembers();
        fetchAllocations();
      } else {
        const data = await response.json();
        alert(data.error || "Failed to delete member");
      }
    } catch (error) {
      console.error("Failed to delete member:", error);
    } finally {
      setDeletingMemberId(null);
    }
  };

  const handleToggleAllocationStatus = async (allocationId: string, currentStatus: string) => {
    const newStatus = currentStatus === "signed" ? "promised" : "signed";
    setTogglingStatusId(allocationId);

    try {
      const response = await fetch("/api/admin/allocations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: allocationId, status: newStatus }),
      });

      if (response.ok) {
        setAllocations((prev) =>
          prev.map((a) => (a.id === allocationId ? { ...a, status: newStatus as "signed" | "promised" } : a))
        );
      } else {
        const data = await response.json();
        alert(data.error || "Failed to update status");
      }
    } catch (error) {
      console.error("Failed to update status:", error);
    } finally {
      setTogglingStatusId(null);
    }
  };

  const handleAddAllocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAllocation.userId || !newAllocation.grantDate || !newAllocation.shares) return;
    const strikeValue = parseFloat(newAllocation.strikePrice);
    // Same rule as the server: a typed strike must be > 0, an empty one needs a strike tier.
    setStrikeTouched(true);
    if (strikeInputError(newAllocation.strikePrice, newAllocation.grantDate, facts)) return;
    const allocationVestingError = vestingChoiceError(allocationVesting);
    if (allocationVestingError) {
      alert(allocationVestingError);
      return;
    }

    setAddingAllocation(true);
    try {
      const response = await fetch("/api/admin/allocations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: newAllocation.userId,
          grantDate: newAllocation.grantDate,
          shares: parseInt(newAllocation.shares, 10),
          equityType: newAllocation.equityType,
          strikePrice: newAllocation.strikePrice.trim() === "" ? undefined : strikeValue,
          status: newAllocation.status,
          grantReference: newAllocation.grantReference || null,
          vesting: vestingRequestBody(allocationVesting),
        }),
      });

      if (response.ok) {
        setNewAllocation({
          userId: "",
          grantDate: "",
          shares: "",
          equityType: "BSA",
          strikePrice: "",
          status: "signed",
          grantReference: "",
        });
        setStrikeEdited(false);
        setStrikeTouched(false);
        setAllocationVesting(initialVesting());
        setShowAddForm(false);
        fetchAllocations();
      } else {
        const data = await response.json();
        alert(data.error || "Failed to add allocation");
      }
    } catch (error) {
      console.error("Failed to add allocation:", error);
      alert("Failed to add allocation");
    } finally {
      setAddingAllocation(false);
    }
  };

  const openVestingEdit = (a: AdminAllocation) => {
    setVestingError(null);
    const current = a.vesting?.recorded
      ? { cliffMonths: a.vesting.cliffMonths, totalMonths: a.vesting.totalMonths, yearlyPercentages: a.vesting.yearlyPercentages }
      : null;
    const choice = current
      ? {
          templateId: templateForTerms(current),
          custom: {
            cliffMonths: String(current.cliffMonths),
            totalMonths: String(current.totalMonths),
            yearlyPercentages: current.yearlyPercentages.join("/"),
          },
        }
      : initialVesting();
    setVestingEdit({
      id: a.id,
      label: `${a.user?.fullName || a.user?.email || "Unknown"} · ${formatNumber(a.shares)} ${a.equityType}${a.grantReference ? ` (${a.grantReference})` : ""}`,
      choice,
    });
  };

  const saveVestingEdit = async () => {
    if (!vestingEdit) return;
    const invalid = vestingChoiceError(vestingEdit.choice);
    if (invalid) return setVestingError(invalid);
    setVestingSaving(true);
    setVestingError(null);
    try {
      const response = await fetch("/api/admin/allocations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: vestingEdit.id, vesting: vestingRequestBody(vestingEdit.choice) }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not set the vesting");
      setVestingEdit(null);
      fetchAllocations();
    } catch (error) {
      setVestingError(error instanceof Error ? error.message : "Could not set the vesting");
    } finally {
      setVestingSaving(false);
    }
  };

  const handleDeleteAllocation = async (id: string) => {
    if (!confirm("Are you sure you want to delete this allocation?")) return;

    setDeletingAllocationId(id);
    try {
      const response = await fetch(`/api/admin/allocations?id=${id}`, {
        method: "DELETE",
      });

      if (response.ok) {
        fetchAllocations();
      } else {
        const data = await response.json();
        alert(data.error || "Failed to delete allocation");
      }
    } catch (error) {
      console.error("Failed to delete allocation:", error);
    } finally {
      setDeletingAllocationId(null);
    }
  };

  const toggleAdminRole = async (memberId: string, currentRole: string) => {
    setUpdatingMember(memberId);
    const newRole: MemberRow["role"] = currentRole === "admin" ? "holder" : "admin";

    try {
      const response = await fetch("/api/admin/members", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId, role: newRole }),
      });

      if (response.ok) {
        setMembers((prev) =>
          prev.map((m) => (m.id === memberId ? { ...m, role: newRole } : m))
        );
      } else {
        const data = await response.json();
        alert(data.error || "Failed to update role");
      }
    } catch (error) {
      console.error("Failed to update role:", error);
    } finally {
      setUpdatingMember(null);
    }
  };

  useEffect(() => {
    setMounted(true);
    fetchMembers();
    fetchAllocations();
    fetch("/api/admin/changes?status=pending")
      .then((r) => (r.ok ? r.json() : { changes: [] }))
      .then((d) => setPendingCount((d.changes ?? []).length))
      .catch(() => {});
  }, [fetchMembers, fetchAllocations]);

  const formatCurrency = (value: number) => {
    const { locale, currency } = brand;
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(value);
  };

  const formatNumber = (value: number) => {
    return new Intl.NumberFormat(brand.locale).format(value);
  };

  if (!mounted) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="animate-pulse text-muted-foreground">Loading admin...</div>
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto max-w-5xl px-4 py-8">
        {/* Header */}
        <div className="mb-8">
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground mb-4"
          >
            <ChevronLeft className="h-4 w-4" />
            Back to Dashboard
          </Link>
          <div className="flex items-center justify-between">
            <div>
              <h1 className="font-display text-2xl font-bold text-foreground flex items-center gap-2">
                <Settings className="h-6 w-6" />
                Admin Backoffice
              </h1>
              <p className="text-muted-foreground text-sm mt-1">
                People, grants, documents and every change, with who made it and how
              </p>
            </div>
            <div className="flex items-center gap-2">
              <ThemeToggle />
              <Link href={brand.helpUrl}>
                <Button variant="outline">
                  <HelpCircle className="h-4 w-4 mr-2" />
                  Help Center
                </Button>
              </Link>
              <UserMenu user={user} profile={profile} />
            </div>
          </div>
        </div>

        <Tabs value={tab} onValueChange={(v) => setTab(v as AdminTab)} className="mb-6">
          <TabsList>
            <TabsTrigger value="people">People & grants</TabsTrigger>
            <TabsTrigger value="changes">
              <Inbox className="h-3.5 w-3.5 mr-1.5" />
              Drafted changes{pendingCount > 0 ? ` (${pendingCount})` : ""}
            </TabsTrigger>
            <TabsTrigger value="register">Register</TabsTrigger>
            {/* Documents has its own page (by person, by folder). */}
            <Link
              href="/admin/documents"
              className="inline-flex items-center justify-center whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-all duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/50"
            >
              Documents
            </Link>
            {/* Share plans have their own pages too (the list, then one page per plan). */}
            <Link
              href="/admin/plans"
              className="inline-flex items-center justify-center whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-all duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/50"
            >
              Plans
            </Link>
            <TabsTrigger value="activity">Activity</TabsTrigger>
            <TabsTrigger value="webhooks">Webhooks</TabsTrigger>
            <TabsTrigger value="company">Company</TabsTrigger>
          </TabsList>
        </Tabs>

        {tab === "changes" && (
          <ChangesPanel
            onCountChange={setPendingCount}
            onApplied={() => {
              // Applied drafts can change grants, people and company facts: reload all of them.
              // Company facts come from the server component, so refresh it too.
              fetchMembers();
              fetchAllocations();
              router.refresh();
            }}
          />
        )}
        {tab === "register" && <RegisterPanel />}
        {tab === "activity" && <ActivityPanel />}
        {tab === "webhooks" && <WebhooksPanel />}
        {tab === "company" && <CompanyPanel facts={facts} isOwner={isOwner} pool={pool} registerLinks={registerLinks} />}

        {tab === "people" && (
        <div className="space-y-6">
          <InviteCard onInvited={fetchMembers} />
          {/* Team Members Management */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Users className="h-5 w-5" />
                    Team Members
                  </CardTitle>
                  <CardDescription>
                    Manage team access and admin privileges.{" "}
                    {allowedEmailDomains().length ? `Only ${domainsLabel()} emails allowed.` : "Invite-only: people you add here can sign in."}
                  </CardDescription>
                </div>
                {!showAddMemberForm && (
                  <Button onClick={() => { setShowAddMemberForm(true); setAddMemberError(null); }} size="sm">
                    <UserPlus className="h-4 w-4 mr-2" />
                    Add Member
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {/* Success message */}
              {addMemberSuccess && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="mb-4 p-3 rounded-lg bg-success/10 border border-success/20 text-sm text-success"
                >
                  {addMemberSuccess}
                </motion.div>
              )}

              {/* Error message */}
              {addMemberError && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="mb-4 p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-sm text-destructive"
                >
                  {addMemberError}
                </motion.div>
              )}

              {/* Add Member Form */}
              {showAddMemberForm && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  className="mb-6 p-4 rounded-lg border border-primary/20 bg-primary/5"
                >
                  <form onSubmit={handleAddMember}>
                    <div className="flex items-center justify-between mb-4">
                      <h4 className="font-medium flex items-center gap-2">
                        <UserPlus className="h-4 w-4" />
                        Add New Team Member
                      </h4>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setShowAddMemberForm(false)}
                      >
                        Cancel
                      </Button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* Full Name */}
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Full Name *
                        </label>
                        <input
                          type="text"
                          value={newMember.fullName}
                          onChange={(e) =>
                            setNewMember({ ...newMember, fullName: e.target.value })
                          }
                          placeholder="e.g., Marie Dupont"
                          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          required
                        />
                      </div>

                      {/* Email */}
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Email *
                        </label>
                        <div className="mt-1 flex">
                          <input
                            type="text"
                            value={newMember.email}
                            onChange={(e) =>
                              setNewMember({ ...newMember, email: e.target.value })
                            }
                            placeholder="marie"
                            className="w-full rounded-l-md border border-r-0 border-input bg-background px-3 py-2 text-sm"
                            required
                          />
                          {allowedEmailDomains().length > 0 && !newMember.email.includes("@") && (
                            <span className="inline-flex items-center rounded-r-md border border-input bg-muted px-3 text-sm text-muted-foreground">
                              @{allowedEmailDomains()[0]}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Number of Stocks */}
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Number of Stocks *
                        </label>
                        <input
                          type="number"
                          value={newMember.shares}
                          onChange={(e) =>
                            setNewMember({ ...newMember, shares: e.target.value })
                          }
                          placeholder="e.g., 500"
                          min="1"
                          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          required
                        />
                      </div>

                      {/* Vesting Start Date */}
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Vesting Start Date *
                        </label>
                        <input
                          type="date"
                          value={newMember.vestingStartDate}
                          onChange={(e) => {
                            const vestingStartDate = e.target.value;
                            const tier = tierStrikeFor(vestingStartDate, facts);
                            setNewMember({
                              ...newMember,
                              vestingStartDate,
                              strikePrice: memberStrikeEdited || tier === null ? newMember.strikePrice : String(tier),
                            });
                          }}
                          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          required
                        />
                      </div>

                      {/* Strike Price */}
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Strike Price{hasStrikeTiers ? "" : " *"}
                        </label>
                        <input
                          type="number"
                          step="any"
                          min="0.000001"
                          placeholder={hasStrikeTiers ? "From the strike tier of the date" : "Required: no strike tiers recorded"}
                          value={newMember.strikePrice}
                          onChange={(e) => {
                            setMemberStrikeEdited(e.target.value.trim() !== "");
                            setNewMember({ ...newMember, strikePrice: e.target.value });
                          }}
                          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          required={!hasStrikeTiers}
                        />
                      </div>
                    </div>

                    <div className="mt-4">
                      <VestingFields idPrefix="member-vesting" value={memberVesting} onChange={setMemberVesting} />
                    </div>

                    {/* Defaults info */}
                    <div className="mt-3 p-2 rounded bg-muted/50 text-xs text-muted-foreground">
                      Defaults: BSA type, status signed. The strike comes from the company&apos;s strike tier for the date unless you enter one. The member can log in via magic link at {brand.appUrl.replace(/^https?:\/\//, "")}.
                    </div>

                    {/* Submit */}
                    <div className="mt-4 flex justify-end">
                      <Button
                        type="submit"
                        disabled={
                          !newMember.fullName ||
                          !newMember.email ||
                          !newMember.shares ||
                          !newMember.vestingStartDate ||
                          addingMember
                        }
                      >
                        {addingMember ? (
                          <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        ) : (
                          <UserPlus className="h-4 w-4 mr-2" />
                        )}
                        {addingMember ? "Creating..." : "Create Member & Allocation"}
                      </Button>
                    </div>
                  </form>
                </motion.div>
              )}

              {membersLoading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : members.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">
                  No team members yet. Share the login link with your team.
                </p>
              ) : (
                <div className="space-y-3">
                  {members.map((member) => (
                    <div
                      key={member.id}
                      className="flex items-center justify-between p-3 rounded-lg bg-muted/50 border border-border"
                    >
                      <div className="flex items-center gap-3">
                        <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
                          {member.avatar_url ? (
                            <img
                              src={member.avatar_url}
                              alt=""
                              className="h-10 w-10 rounded-full"
                            />
                          ) : (
                            <span className="text-sm font-medium text-primary">
                              {member.email?.charAt(0).toUpperCase()}
                            </span>
                          )}
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-medium">
                              {member.full_name || member.email?.split("@")[0]}
                            </p>
                            {member.role !== "holder" && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs bg-primary/10 text-primary">
                                <ShieldCheck className="h-3 w-3" />
                                {member.role === "owner" ? "Owner" : "Admin"}
                              </span>
                            )}
                            {member.id === user.id && (
                              <span className="text-xs text-muted-foreground">(You)</span>
                            )}
                            {member.status === "invited" && (
                              <span
                                className="inline-flex items-center px-1.5 py-0.5 rounded text-xs bg-warning/10 text-warning"
                                title="Has not accepted yet: sees nothing of the company until they do."
                              >
                                Invited
                              </span>
                            )}
                            {member.status === "declined" && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs bg-muted text-muted-foreground" title="Declined the invitation.">
                                Declined
                              </span>
                            )}
                            {member.departure && (
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded text-xs ${
                                  member.departure.status === "left" ? "bg-muted text-muted-foreground" : "bg-warning/10 text-warning"
                                }`}
                              >
                                {member.departure.status === "left" ? "Left" : "Leaving"} on {formatDateOnly(member.departure.terminationDate, brand.locale)}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">{member.email}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-muted-foreground">Admin</span>
                          {updatingMember === member.id ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Switch
                              checked={member.role !== "holder"}
                              onCheckedChange={() => toggleAdminRole(member.id, member.role)}
                              disabled={member.id === user.id || member.role === "owner"}
                            />
                          )}
                        </div>
                        {isOwner && member.id !== user.id && (
                          <ResetMfaButton memberId={member.id} memberName={member.full_name || member.email || "this member"} />
                        )}
                        {member.id !== user.id && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-destructive"
                            onClick={() => handleDeleteMember(member.id, member.full_name || member.email || "this member")}
                            disabled={deletingMemberId === member.id}
                          >
                            {deletingMemberId === member.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-4 p-3 rounded-lg bg-primary/5 border border-primary/10">
                <div className="flex items-start gap-2">
                  <Shield className="h-4 w-4 text-primary mt-0.5" />
                  <div className="text-xs text-muted-foreground">
                    <p className="font-medium text-foreground">Security Notes:</p>
                    <ul className="mt-1 space-y-1">
                      <li>• {allowedEmailDomains().length ? `Only ${domainsLabel()} emails can sign up` : "Invite-only: only people added here can sign in"}</li>
                      <li>• Admins can access this backoffice and manage members</li>
                      <li>• You cannot remove your own admin privileges</li>
                    </ul>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Member Stock Summary */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <TrendingUp className="h-5 w-5" />
                    Member Stock Summary
                  </CardTitle>
                  <CardDescription>
                    Overview of all equity allocations across team members.
                  </CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <ExportButtons />
                  <ExportOcfButton />
                  {!showAddForm && (
                    <Button onClick={() => setShowAddForm(true)} size="sm">
                      <Plus className="h-4 w-4 mr-2" />
                      Add Allocation
                    </Button>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {/* Add Allocation Form */}
              {showAddForm && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  className="mb-6 p-4 rounded-lg border border-primary/20 bg-primary/5"
                >
                  <form onSubmit={handleAddAllocation}>
                    <div className="flex items-center justify-between mb-4">
                      <h4 className="font-medium">Add New Allocation</h4>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setShowAddForm(false)}
                      >
                        Cancel
                      </Button>
                    </div>

                    <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                      {/* Employee Select */}
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Employee *
                        </label>
                        <select
                          value={newAllocation.userId}
                          onChange={(e) =>
                            setNewAllocation({ ...newAllocation, userId: e.target.value })
                          }
                          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          required
                        >
                          <option value="">Select employee...</option>
                          {members.map((member) => (
                            <option key={member.id} value={member.id}>
                              {member.full_name || member.email?.split("@")[0]} ({member.email})
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Grant Date */}
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Grant Date *
                        </label>
                        <input
                          type="date"
                          value={newAllocation.grantDate}
                          onChange={(e) => {
                            const grantDate = e.target.value;
                            const tier = tierStrikeFor(grantDate, facts);
                            setNewAllocation({
                              ...newAllocation,
                              grantDate,
                              // Follow the tier of the new date unless the admin typed a strike.
                              strikePrice: strikeEdited || tier === null ? newAllocation.strikePrice : String(tier),
                            });
                          }}
                          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          required
                        />
                      </div>

                      {/* Shares */}
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Shares *
                        </label>
                        <input
                          type="number"
                          value={newAllocation.shares}
                          onChange={(e) =>
                            setNewAllocation({ ...newAllocation, shares: e.target.value })
                          }
                          placeholder="e.g., 500"
                          min="1"
                          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          required
                        />
                      </div>

                      {/* Equity Type */}
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Equity Type
                        </label>
                        <select
                          value={newAllocation.equityType}
                          onChange={(e) =>
                            setNewAllocation({
                              ...newAllocation,
                              equityType: e.target.value as "BSPCE" | "BSA" | "SO",
                            })
                          }
                          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                        >
                          <option value="BSA">BSA</option>
                          <option value="BSPCE">BSPCE</option>
                          <option value="SO">SO</option>
                        </select>
                      </div>

                      {/* Strike Price */}
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Strike Price{hasStrikeTiers ? "" : " *"}
                        </label>
                        <input
                          type="number"
                          step="any"
                          min="0.000001"
                          placeholder={hasStrikeTiers ? "From the strike tier of the grant date" : "Required: no strike tiers recorded"}
                          value={newAllocation.strikePrice}
                          onChange={(e) => {
                            setStrikeEdited(e.target.value.trim() !== "");
                            if (e.target.value.trim() !== "") setStrikeTouched(true);
                            setNewAllocation({ ...newAllocation, strikePrice: e.target.value });
                          }}
                          aria-invalid={allocationStrikeError ? true : undefined}
                          aria-describedby={allocationStrikeError ? "allocation-strike-error" : undefined}
                          className={`mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm ${allocationStrikeError ? "border-destructive" : "border-input"}`}
                          required={!hasStrikeTiers}
                        />
                        {allocationStrikeError && (
                          <p id="allocation-strike-error" role="alert" className="mt-1 text-xs text-destructive">
                            {allocationStrikeError}
                          </p>
                        )}
                      </div>

                      {/* Status */}
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Status
                        </label>
                        <select
                          value={newAllocation.status}
                          onChange={(e) =>
                            setNewAllocation({
                              ...newAllocation,
                              status: e.target.value as "signed" | "promised",
                            })
                          }
                          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                        >
                          <option value="signed">Signed</option>
                          <option value="promised">Promised</option>
                        </select>
                      </div>

                      {/* Vesting */}
                      <div className="col-span-2 md:col-span-3">
                        <VestingFields idPrefix="allocation-vesting" value={allocationVesting} onChange={setAllocationVesting} />
                      </div>

                      {/* Grant Reference */}
                      <div className="md:col-span-2">
                        <label className="text-xs font-medium text-muted-foreground">
                          Grant Reference (optional)
                        </label>
                        <input
                          type="text"
                          value={newAllocation.grantReference}
                          onChange={(e) =>
                            setNewAllocation({ ...newAllocation, grantReference: e.target.value })
                          }
                          placeholder="e.g., BSA 2024-1"
                          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                        />
                      </div>

                      {/* Submit Button */}
                      <div className="flex items-end">
                        <Button
                          type="submit"
                          disabled={
                            !newAllocation.userId ||
                            !newAllocation.grantDate ||
                            !newAllocation.shares ||
                            addingAllocation
                          }
                          className="w-full"
                        >
                          {addingAllocation ? (
                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                          ) : (
                            <Plus className="h-4 w-4 mr-2" />
                          )}
                          {addingAllocation ? "Adding..." : "Add Allocation"}
                        </Button>
                      </div>
                    </div>
                  </form>
                </motion.div>
              )}

              {!allocationsLoading && withoutVesting.length > 0 && (
                <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">
                  <span>
                    {withoutVesting.length} grant{withoutVesting.length === 1 ? " has" : "s have"} no vesting: set it.
                    Until then the holder sees &quot;Vesting not recorded&quot; and no vested figure.
                  </span>
                  <Button size="sm" variant="outline" onClick={() => openVestingEdit(withoutVesting[0])}>
                    Set vesting
                  </Button>
                </div>
              )}

              {vestingEdit && (
                <div className="mb-4 rounded-lg border border-primary/20 bg-primary/5 p-4" role="dialog" aria-label="Set vesting">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="font-medium">Set vesting: {vestingEdit.label}</h4>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setVestingEdit(null)}>
                      Cancel
                    </Button>
                  </div>
                  <div className="max-w-xl space-y-3">
                    <VestingFields
                      idPrefix="edit-vesting"
                      value={vestingEdit.choice}
                      onChange={(choice) => setVestingEdit({ ...vestingEdit, choice })}
                    />
                    {vestingError && <p className="text-sm text-destructive">{vestingError}</p>}
                    <p className="text-xs text-muted-foreground">The change is recorded in the activity log with your name.</p>
                    <Button size="sm" onClick={saveVestingEdit} disabled={vestingSaving}>
                      {vestingSaving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                      Save vesting
                    </Button>
                  </div>
                </div>
              )}

              {allocationsLoading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : allocations.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">
                  No equity allocations yet. Add allocations for team members.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-border">
                        <th className="py-2 px-3 text-left text-xs font-medium text-muted-foreground">
                          Member
                        </th>
                        <th className="py-2 px-3 text-left text-xs font-medium text-muted-foreground">
                          Grant Reference
                        </th>
                        <th className="py-2 px-3 text-left text-xs font-medium text-muted-foreground">
                          Type
                        </th>
                        <th className="py-2 px-3 text-right text-xs font-medium text-muted-foreground">
                          Shares
                        </th>
                        <th className="py-2 px-3 text-right text-xs font-medium text-muted-foreground" title="Vested today. Vesting stops at a departure date.">
                          Vested today
                        </th>
                        <th className="py-2 px-3 text-right text-xs font-medium text-muted-foreground">
                          Exercised
                        </th>
                        <th className="py-2 px-3 text-right text-xs font-medium text-muted-foreground" title="Still held and not exercised (lapsed and forfeited shares excluded)">
                          Remaining
                        </th>
                        <th className="py-2 px-3 text-left text-xs font-medium text-muted-foreground">
                          Grant Date
                        </th>
                        <th className="py-2 px-3 text-right text-xs font-medium text-muted-foreground">
                          Strike Price
                        </th>
                        <th className="py-2 px-3 text-center text-xs font-medium text-muted-foreground">
                          Status
                        </th>
                        <th className="py-2 px-3 text-center text-xs font-medium text-muted-foreground">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {allocations.map((allocation) => (
                        <tr key={allocation.id} className="border-b border-border/50">
                          <td className="py-2 px-3">
                            <div>
                              <p className="text-sm font-medium">
                                {allocation.user?.fullName || allocation.user?.email?.split("@")[0] || "Unknown"}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {allocation.user?.email || "No email"}
                              </p>
                              {allocation.terminationDate && (
                                <p className="text-xs text-warning">
                                  Departure {formatDateOnly(allocation.terminationDate, brand.locale)}
                                </p>
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-3">
                            <span className="text-sm text-muted-foreground">
                              {allocation.grantReference || "-"}
                            </span>
                          </td>
                          <td className="py-2 px-3">
                            <span className="text-sm">{allocation.equityType}</span>
                          </td>
                          <td className="py-2 px-3 text-right">
                            <span className="text-sm font-medium">
                              {formatNumber(allocation.shares)}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right">
                            {allocation.vestedShares === null ? (
                              <button
                                type="button"
                                onClick={() => openVestingEdit(allocation)}
                                className="text-xs text-amber-700 dark:text-amber-300 underline underline-offset-2"
                                title="No vesting terms on this grant and no company default. Click to set it."
                              >
                                Vesting not recorded
                              </button>
                            ) : (
                              <>
                                <span className="text-sm">{formatNumber(allocation.vestedShares)}</span>
                                <p className="text-xs text-muted-foreground">
                                  <button
                                    type="button"
                                    onClick={() => openVestingEdit(allocation)}
                                    className="hover:underline"
                                    title="Change this grant's vesting"
                                  >
                                    {allocation.vesting.label}
                                  </button>
                                </p>
                              </>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <span className="text-sm">{formatNumber(allocation.exercisedShares)}</span>
                          </td>
                          <td className="py-2 px-3 text-right">
                            <span className="text-sm">{formatNumber(allocation.remainingShares)}</span>
                            {(allocation.forfeitedShares > 0 || allocation.lapsedShares > 0) && (
                              <p className="text-xs text-muted-foreground">
                                {[
                                  allocation.forfeitedShares > 0 ? `${formatNumber(allocation.forfeitedShares)} forfeited` : null,
                                  allocation.lapsedShares > 0 ? `${formatNumber(allocation.lapsedShares)} lapsed` : null,
                                ]
                                  .filter(Boolean)
                                  .join(", ")}
                              </p>
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <span className="text-sm">
                              {/* A calendar date: parsed and printed in UTC, never shifted a day by the viewer's time zone. */}
                              {formatDateOnly(allocation.grantDate, brand.locale)}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right">
                            <span className="text-sm">
                              {formatCurrency(allocation.strikePrice)}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-center">
                            {togglingStatusId === allocation.id ? (
                              <Loader2 className="h-4 w-4 animate-spin mx-auto" />
                            ) : (
                              <div className="flex flex-col items-center gap-1">
                                <button
                                  onClick={() => handleToggleAllocationStatus(allocation.id, allocation.status)}
                                  className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity ${
                                    allocation.status === "signed"
                                      ? "bg-success/10 text-success"
                                      : "bg-warning/10 text-warning"
                                  }`}
                                  title={`Click to change to ${allocation.status === "signed" ? "Promised" : "Signed"}`}
                                >
                                  {allocation.status === "signed" ? "Signed" : "Promised"}
                                </button>
                                {allocation.pendingExerciseShares > 0 && (
                                  <span
                                    className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-status-warning-light text-status-warning-dark border border-status-warning/20"
                                    title={
                                      [
                                        `${formatAmount(allocation.pendingExerciseAmount)} to pay`,
                                        allocation.pendingExerciseDate ? `Expected ${allocation.pendingExerciseDate}` : null,
                                        allocation.pendingExerciseNote,
                                      ]
                                        .filter(Boolean)
                                        .join(" · ") || undefined
                                    }
                                  >
                                    Pending exercise · {formatNumber(allocation.pendingExerciseShares)} · {formatAmount(allocation.pendingExerciseAmount)}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-3 text-center">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-muted-foreground hover:text-destructive"
                              onClick={() => handleDeleteAllocation(allocation.id)}
                              disabled={deletingAllocationId === allocation.id}
                            >
                              {deletingAllocationId === allocation.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" />
                              )}
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-border">
                        <td colSpan={3} className="py-2 px-3 text-sm font-medium">
                          Total ({allocations.length} grants)
                        </td>
                        <td className="py-2 px-3 text-right text-sm font-bold">
                          {formatNumber(allocations.reduce((sum, a) => sum + a.shares, 0))}
                        </td>
                        <td className="py-2 px-3 text-right text-sm font-medium">
                          {formatNumber(allocations.reduce((sum, a) => sum + (a.vestedShares ?? 0), 0))}
                          {withoutVesting.length > 0 && (
                            <p className="text-xs font-normal text-muted-foreground">excludes {withoutVesting.length} without vesting</p>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right text-sm font-medium">
                          {formatNumber(allocations.reduce((sum, a) => sum + a.exercisedShares, 0))}
                        </td>
                        <td className="py-2 px-3 text-right text-sm font-medium">
                          {formatNumber(allocations.reduce((sum, a) => sum + a.remainingShares, 0))}
                        </td>
                        <td colSpan={4}></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
        )}
      </div>
    </main>
  );
}
