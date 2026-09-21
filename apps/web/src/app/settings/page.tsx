import {
  loadBrowserSettings,
  loadZiniaoStores,
} from "@/lib/store-service-client";
import {
  loadCategoryCollectionSummary,
  loadPublishingStoreOptions,
} from "@/lib/publishing-service-client";

export const dynamic = "force-dynamic";

const sheinPlatform = "shein-us-marketplace";

export default async function SettingsPage({ searchParams }: {
  searchParams?: Promise<{ success?: string; error?: string }>;
}) {
  const params = await (searchParams ?? Promise.resolve<{ success?: string; error?: string }>({}));
  const [settings, ziniao, publishingStores, collection] = await Promise.all([
    loadBrowserSettings(),
    loadZiniaoStores(),
    loadPublishingStoreOptions(),
    loadCategoryCollectionSummary(sheinPlatform),
  ]);
  const sheinStores = publishingStores.filter((store) => store.platform === sheinPlatform);
  const collected = collection?.collection;
  return <main className="garden-page min-h-screen bg-[#f9f0ed] px-4 py-6 text-[#351b35] sm:px-8 sm:py-10">
    <div className="mx-auto max-w-3xl">
      <header className="border-b border-[#e2cfd0] pb-7"><p className="font-mono text-[11px] uppercase tracking-[0.22em] text-[#835c71]">Application settings</p><h1 className="mt-2 font-[Iowan_Old_Style,Songti_SC,serif] text-4xl tracking-[-0.05em] sm:text-6xl">应用设置</h1></header>
      {params.success ? <p className="mt-6 border-l-4 border-[#c24b61] bg-white px-4 py-3 text-sm">{params.success}</p> : null}
      {params.error ? <p className="mt-6 border-l-4 border-[#e47a55] bg-white px-4 py-3 text-sm text-[#7b283a]">{params.error}</p> : null}
      <section className="mt-8 rounded-[1.75rem] border border-[#e2cfd0] bg-white p-6">
        <h2 className="text-lg font-semibold">店铺浏览器提供方</h2>
        <p className="mt-2 text-sm leading-6 text-[#835c71]">全局切换会等待当前浏览器动作结束。已有 CloakBrowser Profile 与紫鸟绑定都会保留。</p>
        <form action="/api/settings/browser-provider" method="post" className="mt-5 flex flex-wrap items-center gap-3">
          <select name="activeProvider" defaultValue={settings?.activeProvider ?? "cloak"} className="rounded-full border border-[#e2cfd0] bg-white px-4 py-2.5 text-sm">
            <option value="cloak">CloakBrowser</option>
            <option value="ziniao" disabled={!ziniao.available}>紫鸟 / ZClaw</option>
          </select>
          <button className="rounded-full bg-[#c24b61] px-4 py-2.5 text-xs font-semibold text-white">保存并切换</button>
        </form>
        <div className={`mt-5 rounded-2xl p-4 text-sm ${ziniao.available ? "bg-[#eef6ef]" : "bg-[#fff0e7]"}`}>
          <p className="font-semibold">紫鸟诊断：{ziniao.available ? "CLI 与 Bridge 可用" : "不可用"}</p>
          <p className="mt-1 text-xs leading-5 text-[#835c71]">{ziniao.available ? `发现 ${ziniao.stores.length} 家可绑定店铺。` : ziniao.diagnostic}</p>
        </div>
      </section>
      <section className="mt-8 rounded-[1.75rem] border border-[#e2cfd0] bg-white p-6">
        <h2 className="text-lg font-semibold">SHEIN 类目与字段本地采集</h2>
        <p className="mt-2 text-sm leading-6 text-[#835c71]">先同步整个平台类目树，再对末级类目逐个读取属性字段方案，每读完一个立即写入本地库；已存在的方案会跳过。留空类目即采集全部末级类目，中断后重新提交会接着没读完的继续。</p>
        {collection && collected ? <div className="mt-5 grid gap-3 rounded-2xl bg-[#f7efec] p-4 text-sm sm:grid-cols-4">
          <p><span className="block font-mono text-[11px] uppercase tracking-[0.18em] text-[#835c71]">末级类目</span>{collected.leafCount}</p>
          <p><span className="block font-mono text-[11px] uppercase tracking-[0.18em] text-[#835c71]">已存字段方案</span>{collected.collectedCount}</p>
          <p><span className="block font-mono text-[11px] uppercase tracking-[0.18em] text-[#835c71]">排队中</span>{collected.pendingCount}</p>
          <p><span className="block font-mono text-[11px] uppercase tracking-[0.18em] text-[#835c71]">读取失败</span>{collected.failedCount}</p>
          <p className="sm:col-span-4 text-xs leading-5 text-[#835c71]">本地类目树共 {collection.categoryCount} 个节点{collection.syncedAt ? `，最近同步于 ${collection.syncedAt}` : "，尚未同步"}{collection.truncated ? "（上次读取不完整，可再同步一次）" : ""}。</p>
        </div> : <p className="mt-5 rounded-2xl bg-[#fff0e7] px-4 py-3 text-sm text-[#7b283a]">暂时读不到本地类目库，确认发布服务已启动后再打开本页。</p>}
        <form action="/api/settings/shein-category-collector" method="post" className="mt-5 grid gap-3 sm:grid-cols-2">
          <select name="storeId" required className="rounded-xl border border-[#e2cfd0] px-3 py-2 text-sm">
            {sheinStores.length
              ? sheinStores.map((store) => <option key={store.storeId} value={store.storeId}>{store.name}（{store.connectionStatus === "connected" ? "已连接" : store.connectionStatus}）</option>)
              : <option value="">还没有 SHEIN 店铺</option>}
          </select>
          <input name="category" placeholder="类目名称、类目 ID 或发布范围（女鞋 / 女装）；留空 = 全部末级类目" className="rounded-xl border border-[#e2cfd0] px-3 py-2 text-sm" />
          <label className="flex items-center gap-2 text-xs text-[#835c71] sm:col-span-2">
            <input type="checkbox" name="refresh" className="size-4 rounded border-[#e2cfd0]" />
            重新采集本地已有的类目（用当前接口重刷字段方案）
          </label>
          <button disabled={!sheinStores.length} className="w-fit rounded-full bg-[#c24b61] px-4 py-2.5 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">同步类目树并采集字段</button>
        </form>
        {collected?.pendingCount ? <form action="/api/settings/shein-category-collector" method="post" className="mt-3">
          <input type="hidden" name="action" value="cancel" />
          <button className="w-fit rounded-full border border-[#c24b61] px-4 py-2.5 text-xs font-semibold text-[#7b283a]">暂停排队中的采集</button>
        </form> : null}
      </section>
    </div>
  </main>;
}
