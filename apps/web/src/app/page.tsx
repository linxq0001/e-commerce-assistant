import { ServiceOverview } from "@/components/service-overview";
import { Button } from "@/components/ui/button";
import { loadConfiguredServiceStatuses } from "@/lib/configured-service-statuses";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const statuses = await loadConfiguredServiceStatuses();

  return (
    <main className="min-h-[100dvh] bg-stone-100 px-4 py-5 text-stone-950 sm:px-7 sm:py-7 lg:px-10">
      <div className="mx-auto max-w-7xl">
        <header className="mb-8 flex flex-col gap-5 border-b border-stone-300 pb-7 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="mb-2 font-mono text-xs font-medium uppercase tracking-[0.18em] text-amber-700">
              Commerce workspace
            </p>
            <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
              电商商品助手
            </h1>
            <p className="mt-3 max-w-xl text-sm leading-6 text-stone-600 sm:text-base">
              采集与发布分别运行，维护一侧不会打断另一侧工作。
            </p>
          </div>

          <form method="get">
            <Button type="submit" className="w-full sm:w-auto">
              重新检查
            </Button>
          </form>
        </header>

        <ServiceOverview
          collection={statuses.collection}
          publishing={statuses.publishing}
        />

        <div className="mt-6 flex flex-wrap gap-3">
          <a href="/collection" className="inline-flex min-h-10 items-center rounded-md bg-stone-900 px-4 text-sm font-medium text-stone-50 transition-colors hover:bg-stone-800">打开采集工作台</a>
          <a href="/publishing" className="inline-flex min-h-10 items-center rounded-md border border-stone-300 px-4 text-sm font-medium text-stone-900 transition-colors hover:bg-stone-100">打开发布调度台</a>
          <a href="/imports" className="inline-flex min-h-10 items-center rounded-md border border-stone-400 px-4 text-sm font-medium text-stone-800 transition-colors hover:bg-white">打开离线商品导入</a>
        </div>

        <footer className="mt-10 border-t border-stone-300 pt-5 text-sm text-stone-500">
          本地私有部署，服务只监听 127.0.0.1。
        </footer>
      </div>
    </main>
  );
}
