"use client";

import * as React from "react";
import { cn } from "@/lib/cn";

/**
 * A short definition or caveat shown on hover or keyboard focus. The trigger stays focusable and
 * carries the text as its accessible description.
 */
export function Hint({
  text,
  align = "center",
  className,
  children,
}: {
  text: string;
  align?: "center" | "end";
  className?: string;
  children: React.ReactNode;
}) {
  const id = React.useId();
  return (
    <span tabIndex={0} aria-describedby={id} className={cn("group relative inline-flex cursor-help items-center outline-none focus-visible:ring-2 focus-visible:ring-focus/50 rounded-sm", className)}>
      {children}
      <span
        id={id}
        role="tooltip"
        className={cn(
          "pointer-events-none absolute bottom-full z-30 mb-1.5 w-max max-w-64 whitespace-normal rounded-md bg-popover px-2 py-1 text-left text-xs font-normal text-popover-foreground opacity-0 shadow-md ring-1 ring-surface-ring transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100",
          align === "center" ? "left-1/2 -translate-x-1/2" : "right-0"
        )}
      >
        {text}
      </span>
    </span>
  );
}
