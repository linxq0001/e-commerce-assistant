import { ReportsHeader } from "@/components/reports/reports-header";

export default function ReportsLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <main className="min-h-[calc(100dvh-3.25rem)] bg-[var(--bg-canvas)] px-4 py-4 text-[var(--text-primary)] sm:px-6 sm:py-5 lg:px-7">
      <div className="mx-auto flex max-w-[1600px] flex-col gap-4">
        <ReportsHeader />
        {children}
      </div>
    </main>
  );
}
