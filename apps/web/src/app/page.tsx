import { ServiceOverview } from "@/components/service-overview";
import { Button } from "@/components/ui/button";
import { loadConfiguredServiceStatuses } from "@/lib/configured-service-statuses";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const statuses = await loadConfiguredServiceStatuses();

  return (
    <main className="garden-page min-h-[100dvh] overflow-hidden bg-[#f9f0ed] px-4 py-5 text-[#351b35] sm:px-7 sm:py-7 lg:px-10">
      <div className="mx-auto max-w-7xl">
        <header className="mb-8 flex flex-col gap-5 border-b border-[#e2cfd0] pb-7 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="mb-2 text-xs font-medium text-[#835c71]">商品花园</p>
            <h1 className="font-[Iowan_Old_Style,Songti_SC,serif] text-4xl leading-none tracking-[-0.05em] sm:text-6xl">
              电商商品助手
            </h1>
            <p className="mt-3 max-w-xl text-sm leading-6 text-[#835c71] sm:text-base">
              选品、采集与发布分别运行，维护一侧不会打断另一侧工作。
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
          selection={statuses.selection}
          publishing={statuses.publishing}
        />

      </div>
    </main>
  );
}
