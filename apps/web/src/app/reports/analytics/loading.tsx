export default function ReportsAnalyticsLoading() {
  return (
    <div className="flex flex-col gap-4 animate-pulse">
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="h-9 w-full max-w-md rounded-lg bg-stone-100" />
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, index) => (
            <div
              key={index}
              className="h-24 rounded-lg border border-[var(--border-subtle)] bg-stone-50"
            />
          ))}
        </div>
      </div>
      <div className="h-24 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="h-64 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
        <div className="h-64 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
      </div>
      <div className="h-80 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
    </div>
  );
}
