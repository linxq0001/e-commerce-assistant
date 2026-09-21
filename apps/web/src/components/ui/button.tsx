import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const buttonVariants = cva(
  "inline-flex min-h-10 items-center justify-center rounded-lg px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--garden-peach)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--garden-plum)] text-[var(--garden-cream)] hover:bg-[#4b2c4b] active:bg-[var(--garden-plum)]",
        primary:
          "bg-[var(--garden-rose)] text-white hover:bg-[var(--garden-rose-hover)] active:bg-[var(--garden-rose)]",
        outline:
          "border border-[var(--garden-border-strong)] bg-transparent text-[var(--garden-plum)] hover:border-[var(--garden-rose)] hover:bg-[var(--garden-cream)]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export function Button({
  className,
  variant,
  ...props
}: ComponentProps<"button"> & VariantProps<typeof buttonVariants>) {
  return (
    <button
      data-slot="button"
      className={cn(buttonVariants({ variant }), className)}
      {...props}
    />
  );
}
