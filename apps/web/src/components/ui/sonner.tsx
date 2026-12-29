"use client";

import { Toaster as Sonner, type ToasterProps } from "sonner";

export function Toaster({ ...props }: ToasterProps) {
  return (
    <Sonner
      theme="light"
      position="top-right"
      richColors
      closeButton
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            "group toast bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-default)] shadow-lg",
          description: "text-[var(--text-muted)]",
          actionButton: "bg-[var(--accent-brand)] text-white",
          cancelButton: "bg-[var(--bg-subtle)] text-[var(--text-primary)]",
        },
      }}
      {...props}
    />
  );
}
