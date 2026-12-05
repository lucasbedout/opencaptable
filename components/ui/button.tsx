"use client";

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";

// Allo design system button (allo-design-system src/button/tokens.ts), same variant names as before.
const buttonVariants = cva(
  "inline-flex items-center justify-center whitespace-nowrap text-sm font-medium transition-[color,background-color,box-shadow,transform] duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/50 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default:
          "bg-action text-white shadow-xs ring-1 ring-inset ring-fill-edge hover:bg-primary-darkest dark:hover:bg-primary-default",
        destructive:
          "bg-status-danger-light text-status-danger-dark ring-1 ring-inset ring-status-danger/10 hover:bg-status-danger/15",
        outline:
          "bg-background text-foreground shadow-xs ring-1 ring-inset ring-control-edge hover:bg-neutral-3",
        secondary:
          "bg-neutral-5 text-foreground ring-1 ring-inset ring-neutral-alpha-5 hover:bg-neutral-10",
        ghost: "text-neutral-80 hover:bg-neutral-5 hover:text-foreground",
        link: "text-primary-text underline-offset-4 hover:underline",
        gradient:
          "bg-allo-primary text-white shadow-xs ring-1 ring-inset ring-fill-edge hover:opacity-90",
      },
      size: {
        default: "h-8 px-3 py-2 rounded-xl",
        sm: "h-7 rounded-lg px-2.5 text-xs",
        lg: "h-9 rounded-xl px-4",
        icon: "h-8 w-8 rounded-xl",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => {
    return (
      <button
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
