import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Card({ className, ...props }: ComponentProps<"article">) {
  return (
    <article
      data-slot="card"
      className={cn(
        "rounded-xl border border-stone-200 bg-white shadow-[0_18px_45px_-35px_rgba(28,25,23,0.38)]",
        className,
      )}
      {...props}
    />
  );
}
