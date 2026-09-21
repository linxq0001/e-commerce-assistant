import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex w-fit items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-medium",
  {
    variants: {
      variant: {
        available:
          "border-[#b9d59f] bg-[#eaf3e3] text-[#244332]",
        unavailable:
          "border-[#ffc8b4] bg-[#fff0e7] text-[#7b283a]",
      },
    },
    defaultVariants: {
      variant: "available",
    },
  },
);

export function Badge({
  className,
  variant,
  ...props
}: ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}
