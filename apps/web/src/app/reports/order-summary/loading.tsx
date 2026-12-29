export default function OrderSummaryLoading() {
  return (
    <div className="flex flex-col gap-4 animate-pulse">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="h-24 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          />
        ))}
      </div>
      <div className="h-28 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
      <div className="h-96 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
    </div>
  );
}
