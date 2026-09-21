import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Card({ className, ...props }: ComponentProps<"article">) {
  return (
    <article
      data-slot="card"
      className={cn(
        "rounded-[var(--radius)] border border-[var(--garden-border)] bg-[var(--garden-surface)] shadow-[var(--garden-panel-shadow)]",
        className,
      )}
      {...props}
    />
  );
}
