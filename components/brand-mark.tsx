import Image from "next/image";
import { appConfig } from "@/lib/app-config";
import { cn } from "@/lib/cn";

/** The company logo from NEXT_PUBLIC_LOGO_PATH, or its initials when no logo is configured. */
export function BrandMark({ size = 28, className }: { size?: number; className?: string }) {
  const { logoPath, companyShortName } = appConfig();
  if (logoPath) {
    return <Image src={logoPath} alt={companyShortName} width={size} height={size} className={cn("rounded-md", className)} />;
  }
  const initials = companyShortName
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 3)
    .toUpperCase();
  return (
    <span
      className={cn("inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground font-semibold", className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }}
      aria-label={companyShortName}
    >
      {initials}
    </span>
  );
}
