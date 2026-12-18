import { cn } from "@/lib/utils";

export const segmentedGroupClass =
  "inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--bg-muted)] p-1";

export function segmentedOptionClass(active: boolean, className?: string): string {
  return cn(
    "inline-flex min-h-9 items-center justify-center rounded-md px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-focus)]",
    active
      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-card)]"
      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
    className,
  );
}

export function SegmentedControl<T extends string>({
  ariaLabel,
  value,
  onChange,
  options,
  className,
}: {
  ariaLabel: string;
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<readonly [T, string]>;
  className?: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className={cn(segmentedGroupClass, className)}>
      {options.map(([optionValue, label]) => (
        <button
          key={optionValue}
          type="button"
          aria-pressed={value === optionValue}
          onClick={() => onChange(optionValue)}
          className={segmentedOptionClass(value === optionValue)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
