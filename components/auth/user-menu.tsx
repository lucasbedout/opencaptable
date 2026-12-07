"use client";

import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { LogOut, User, Shield, ChevronDown, Building2, Check, KeyRound } from "lucide-react";

/** What the menu needs about the signed-in person in the active company. Built server-side. */
export interface Viewer {
  full_name: string | null;
  avatar_url?: string | null;
  /** "admin" for owners and admins of the active company. */
  role: "admin" | "user";
  /** Owner or admin by role, whether or not MFA is done in this session. */
  adminRole?: boolean;
  /** Admin role, but the TOTP step is still to do in this session. */
  mfaPending?: boolean;
  /** A verified authenticator exists (so the pending step is "verify", not "set up"). */
  mfaEnrolled?: boolean;
  companies?: { id: string; name: string }[];
  activeCompanyId?: string;
}

interface UserMenuProps {
  user: {
    email?: string;
    user_metadata?: {
      full_name?: string;
      avatar_url?: string;
    };
  };
  profile?: Viewer | null;
}

export function UserMenu({ user, profile }: UserMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  const displayName =
    profile?.full_name ||
    user.user_metadata?.full_name ||
    user.email?.split("@")[0] ||
    "User";

  const avatarUrl =
    profile?.avatar_url || user.user_metadata?.avatar_url || null;

  const isAdmin = profile?.role === "admin";

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const switchCompany = async (companyId: string) => {
    const r = await fetch("/api/company/switch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companyId }),
    });
    if (r.ok) {
      setIsOpen(false);
      router.push("/dashboard");
      router.refresh();
    }
  };

  // Server-side sign out (/logout clears the session cookies even if the browser auth client is stuck).
  const handleSignOut = () => {
    window.location.assign("/logout");
  };

  return (
    <div className="relative" ref={menuRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-2 rounded-full p-1 pr-2 hover:bg-muted transition-colors"
      >
        {avatarUrl ? (
          <img
            src={avatarUrl}
            alt={displayName}
            className="h-7 w-7 rounded-full"
          />
        ) : (
          <div className="h-7 w-7 rounded-full bg-primary/10 flex items-center justify-center">
            <User className="h-4 w-4 text-primary" />
          </div>
        )}
        <span className="text-sm font-medium text-foreground hidden sm:inline">
          {displayName}
        </span>
        {isAdmin && (
          <span className="hidden sm:inline px-1.5 py-0.5 text-xs font-medium rounded bg-primary/10 text-primary">
            Admin
          </span>
        )}
        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
      </button>

      {isOpen && (
        <div className="absolute right-0 mt-2 w-56 rounded-xl bg-popover shadow-lg ring-1 ring-surface-ring z-50">
          <div className="p-2">
            <div className="px-2 py-1.5 text-sm">
              <p className="font-medium text-foreground">{displayName}</p>
              <p className="text-xs text-muted-foreground">{user.email}</p>
            </div>

            <div className="my-1 h-px bg-border" />

            {(profile?.companies?.length ?? 0) > 1 && (
              <>
                <p className="px-2 pt-1 text-xs text-muted-foreground">Companies</p>
                {profile!.companies!.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => switchCompany(c.id)}
                    className="w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-muted transition-colors"
                  >
                    <Building2 className="h-4 w-4" />
                    <span className="flex-1 text-left truncate">{c.name}</span>
                    {c.id === profile?.activeCompanyId && <Check className="h-3.5 w-3.5" />}
                  </button>
                ))}
                <div className="my-1 h-px bg-border" />
              </>
            )}

            {profile?.mfaPending && (
              <>
                <button
                  onClick={() => {
                    router.push(`/mfa?next=${encodeURIComponent(profile?.adminRole ? "/admin" : "/dashboard")}`);
                    setIsOpen(false);
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-muted transition-colors"
                >
                  <KeyRound className="h-4 w-4" />
                  {profile?.mfaEnrolled ? "Verify authenticator to administer" : "Set up authenticator to administer"}
                </button>
                <div className="my-1 h-px bg-border" />
              </>
            )}

            {profile?.adminRole && !profile?.mfaPending && (
              <button
                onClick={() => {
                  // /mfa with a verified session shows the codes left and "Regenerate recovery codes".
                  router.push(`/mfa?next=${encodeURIComponent("/admin")}`);
                  setIsOpen(false);
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-muted transition-colors"
              >
                <KeyRound className="h-4 w-4" />
                Regenerate recovery codes
              </button>
            )}

            {isAdmin && (
              <>
                <button
                  onClick={() => {
                    router.push("/admin");
                    setIsOpen(false);
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-muted transition-colors"
                >
                  <Shield className="h-4 w-4" />
                  Admin Dashboard
                </button>
                <div className="my-1 h-px bg-border" />
              </>
            )}

            <button
              onClick={handleSignOut}
              className="w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-muted transition-colors text-destructive"
            >
              <LogOut className="h-4 w-4" />
              Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
