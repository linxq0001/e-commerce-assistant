import { loadForwarderDirectory } from "@/lib/product-selection-service-client";

export const dynamic = "force-dynamic";

const quoteFields = [
  { name: "internationalFreightCnyPerKg", label: "国际物流费（元/公斤）", step: "0.01", min: "0.01" },
  { name: "packingFeeCny", label: "打包费（元/票）", step: "0.01", min: "0" },
  { name: "operationFeeCny", label: "操作费（元/票）", step: "0.01", min: "0" },
  { name: "lastMileFeeCny", label: "尾程费（元/票）", step: "0.01", min: "0" },
] as const;

export default async function ForwardersPage({
  searchParams,
}: {
  searchParams?: Promise<{ notice?: string; error?: string }>;
}) {
  const params = await (searchParams ?? Promise.resolve<{ notice?: string; error?: string }>({}));
  const directory = await loadForwarderDirectory();

  return <main className="garden-page min-h-screen bg-[#f9f0ed] px-4 py-6 text-[#351b35] sm:px-8 sm:py-10">
    <div className="mx-auto max-w-4xl">
      <header className="border-b border-[#e2cfd0] pb-7">
        <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-[#835c71]">Forwarder quotes</p>
        <h1 className="mt-2 font-[Iowan_Old_Style,Songti_SC,serif] text-4xl tracking-[-0.05em] sm:text-6xl">货代报价</h1>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-[#835c71]">
          维护每家货代的四项报价。改价后，跟随主货代的已入选商品会自动重算成本与建议价。
        </p>
      </header>

      {params.notice ? <p role="status" className="mt-6 border-l-4 border-emerald-400 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{params.notice}</p> : null}
      {params.error ? <p role="alert" className="mt-6 border-l-4 border-[#c24b61] bg-rose-50 px-4 py-3 text-sm text-[#7b283a]">{params.error}</p> : null}
      {!directory ? <p role="alert" className="mt-6 border-l-4 border-[#c24b61] bg-white px-4 py-3 text-sm text-[#7b283a]">暂时读不到货代目录，确认选品服务已启动后再打开本页。</p> : null}

      <section className="mt-8 rounded-[1.75rem] border border-[#e2cfd0] bg-white p-6">
        <h2 className="text-lg font-semibold">新建货代</h2>
        <form action="/api/selection/forwarders" method="post" className="mt-5 grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1.5 text-xs font-medium text-[#835c71]">
            <span>名称</span>
            <input name="name" required className="min-h-10 rounded-xl border border-[#e2cfd0] px-3 text-sm" />
          </label>
          {quoteFields.map((field) => (
            <label key={field.name} className="grid gap-1.5 text-xs font-medium text-[#835c71]">
              <span>{field.label}</span>
              <input name={field.name} type="number" step={field.step} min={field.min} required className="min-h-10 rounded-xl border border-[#e2cfd0] px-3 font-mono text-sm" />
            </label>
          ))}
          <button className="w-fit rounded-full bg-[#c24b61] px-4 py-2.5 text-xs font-semibold text-white sm:col-span-2">创建货代</button>
        </form>
      </section>

      {directory ? directory.items.map((item) => (
        <section key={item.forwarderId} className="mt-6 rounded-[1.75rem] border border-[#e2cfd0] bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">
                {item.name}
                {item.isPrimary ? <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">主货代</span> : null}
                {!item.enabled ? <span className="ml-2 rounded-full bg-stone-200 px-2 py-0.5 text-xs font-semibold text-stone-600">已停用</span> : null}
              </h2>
            </div>
            {!item.isPrimary && item.enabled ? (
              <form action={`/api/selection/forwarders/${encodeURIComponent(item.forwarderId)}/primary`} method="post">
                <button className="rounded-full border border-[#c24b61] px-4 py-2.5 text-xs font-semibold text-[#7b283a] hover:bg-[#fff0e7]">设为主货代</button>
              </form>
            ) : null}
          </div>
          <form action={`/api/selection/forwarders/${encodeURIComponent(item.forwarderId)}`} method="post" className="mt-5 grid gap-3 sm:grid-cols-2">
            <input type="hidden" name="enabledPresent" value="1" />
            <label className="grid gap-1.5 text-xs font-medium text-[#835c71]">
              <span>名称</span>
              <input name="name" defaultValue={item.name} required className="min-h-10 rounded-xl border border-[#e2cfd0] px-3 text-sm" />
            </label>
            {quoteFields.map((field) => (
              <label key={field.name} className="grid gap-1.5 text-xs font-medium text-[#835c71]">
                <span>{field.label}</span>
                <input name={field.name} type="number" step={field.step} min={field.min} defaultValue={item[field.name]} required className="min-h-10 rounded-xl border border-[#e2cfd0] px-3 font-mono text-sm" />
              </label>
            ))}
            <label className="flex items-center gap-2 text-xs text-[#835c71] sm:col-span-2">
              <input type="checkbox" name="enabled" value="true" defaultChecked={item.enabled} className="size-4 rounded border-[#e2cfd0]" />
              启用（停用后不再进入报价对比；设为主货代的记录无法停用）
            </label>
            <button className="w-fit rounded-full bg-[#c24b61] px-4 py-2.5 text-xs font-semibold text-white sm:col-span-2">保存报价</button>
          </form>
        </section>
      )) : null}
    </div>
  </main>;
}
