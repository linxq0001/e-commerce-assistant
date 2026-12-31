export default function MarketingLoading() {
  return (
    <div className="space-y-4 p-4 sm:p-6">
      <div className="h-8 w-56 animate-pulse rounded bg-[var(--bg-subtle)]" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div
            key={idx}
            className="h-20 animate-pulse rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]"
          />
        ))}
      </div>
      <div className="h-96 animate-pulse rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]" />
    </div>
  );
}
