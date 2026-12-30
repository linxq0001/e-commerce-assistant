export default function ProductDailyLoading() {
  return (
    <div className="flex flex-col gap-4 animate-pulse">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, index) => (
          <div
            key={index}
            className="h-24 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          />
        ))}
      </div>
      <div className="h-14 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
      <div className="h-96 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
    </div>
  );
}
