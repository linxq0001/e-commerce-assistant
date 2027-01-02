export default function OperationsToolsLoading() {
  return (
    <div className="flex flex-col gap-4 animate-pulse">
      <div className="h-20 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
      <div className="h-16 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
      <div className="h-96 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
    </div>
  );
}
