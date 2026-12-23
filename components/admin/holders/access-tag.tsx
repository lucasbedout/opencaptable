import type { HolderAccess } from "@/lib/register/holder-access";
import { cn } from "@/lib/cn";

export const ACCESS_LABEL: Record<HolderAccess["state"], string> = {
  active: "Active",
  invited: "Invited",
  declined: "Declined",
  match: "Same email",
  check: "Similar name",
  ready: "Not invited",
  none: "No email",
};

export function AccessTag({ access }: { access: HolderAccess }) {
  const s = access.state;
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium",
        s === "active" ? "bg-status-success-light text-primary-text" : s === "check" || s === "declined" ? "bg-status-warning-light text-status-warning-dark" : "bg-muted text-muted-foreground"
      )}
    >
      {ACCESS_LABEL[s]}
    </span>
  );
}
