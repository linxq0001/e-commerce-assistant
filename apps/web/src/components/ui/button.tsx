import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const buttonVariants = cva(
  "inline-flex cursor-pointer select-none items-center justify-center gap-2 rounded-md font-medium transition-all duration-100 active:translate-y-px active:scale-[0.98] active:shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--accent-ink)] text-white shadow-xs hover:bg-[var(--accent-ink-hover)] active:bg-[var(--accent-ink-hover)] active:brightness-85",
        primary:
          "bg-[var(--accent-brand)] text-white shadow-xs hover:bg-[var(--accent-brand-hover)] active:bg-[var(--accent-brand-hover)] active:brightness-90",
        secondary:
          "bg-[var(--bg-subtle)] text-[var(--text-primary)] shadow-xs hover:bg-[var(--bg-muted)] active:brightness-95",
        outline:
          "border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs hover:border-[var(--text-subtle)] hover:bg-[var(--bg-subtle)] active:bg-[var(--bg-muted)]",
        ghost:
          "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] active:bg-[var(--bg-muted)]",
        danger:
          "border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-text)] shadow-xs hover:border-red-500 hover:bg-red-100 active:bg-red-200",
        destructive:
          "bg-red-700 text-white shadow-xs hover:bg-red-800 active:bg-red-900",
        link:
          "bg-transparent text-[var(--accent-brand)] underline-offset-4 hover:underline active:opacity-80",
      },
      size: {
        xs: "min-h-7 px-2.5 text-xs",
        sm: "min-h-9 px-3.5 text-sm",
        md: "min-h-10 px-4 text-[15px]",
        lg: "min-h-11 px-5 text-base",
        icon: "size-9 p-0",
        "icon-sm": "size-8 p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  },
);

export type ButtonProps = ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    loading?: boolean;
  };

export function Button({
  className,
  variant,
  size,
  asChild = false,
  loading = false,
  disabled,
  children,
  ...props
}: ButtonProps) {
  if (asChild) {
    return (
      <Slot
        data-slot="button"
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      >
        {children}
      </Slot>
    );
  }
  return (
    <button
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
      disabled={disabled || loading}
      aria-busy={loading ? "true" : props["aria-busy"]}
    >
      {loading ? <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}
