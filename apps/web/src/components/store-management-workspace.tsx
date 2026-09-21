import type { BrowserSettings, ManagedStore, ZiniaoStoreOption } from "@/lib/store-service-client";
import { platformLabel, publicationAttemptReasonLabel, statusLabel } from "./publishing-ui-labels";

export function StoreManagementWorkspace({
  data,
  browserSettings,
  ziniao = { available: false, stores: [] },
  success,
  error,
}: {
  data: { available: boolean; stores: ManagedStore[] };
  browserSettings?: BrowserSettings;
  ziniao?: { available: boolean; stores: ZiniaoStoreOption[]; diagnostic?: string };
  success?: string;
  error?: string;
}) {
  return (
    <main className="garden-page min-h-screen bg-[#f9f0ed] px-4 py-6 text-[#351b35] sm:px-8 sm:py-10">
      <div className="mx-auto max-w-5xl">
        <header className="border-b border-[#e2cfd0] pb-7">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-[#835c71]">Store registry</p>
            <h1 className="mt-2 font-[Iowan_Old_Style,Songti_SC,serif] text-4xl tracking-[-0.05em] sm:text-6xl">店铺管理</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-[#835c71]">每家店独享登录态、Cookie、浏览器 Profile 和固定美国住宅代理；在这里创建、连接或移除店铺。</p>
          </div>
        </header>

        {success ? <p className="mt-6 border-l-4 border-[#c24b61] bg-white px-4 py-3 text-sm">{success}</p> : null}
        {error ? <p className="mt-6 border-l-4 border-[#e47a55] bg-white px-4 py-3 text-sm text-[#7b283a]">{error}</p> : null}

        {!data.available ? <section className="mt-8 border-l-4 border-[#e47a55] bg-white p-6 shadow-sm"><p className="font-mono text-xs uppercase tracking-[0.16em] text-[#7b283a]">Store service offline</p><h2 className="mt-2 text-xl font-semibold">店铺服务暂不可用</h2><p className="mt-2 text-sm text-[#835c71]">启动 store-service 后刷新本页。</p></section> : <>
          <section className="mt-8 grid overflow-hidden rounded-[1.75rem] border border-[#e2cfd0] bg-white lg:grid-cols-[minmax(0,1fr)_18rem]">
            <form action="/api/publishing/stores?returnTo=/stores" method="post" className="p-5 sm:p-6">
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#c24b61]">Add a store</p>
              <h2 className="mt-1 text-lg font-semibold">创建新 SHEIN 店铺</h2>
              <p className="mt-2 text-xs leading-5 text-[#835c71]">保存后将打开此店专属登录窗口；店铺唯一 ID 决定 Profile 与指纹。</p>
              <input type="hidden" name="platform" value="shein-us-marketplace" />
              <label htmlFor="store-name" className="mt-4 block text-xs font-medium">店铺名称</label>
              <input id="store-name" name="name" required placeholder="例如：SHEIN 美国女鞋店" className={inputClass} />
              <label htmlFor="store-platform-id" className="mt-3 block text-xs font-medium">SHEIN 店铺唯一 ID</label>
              <input id="store-platform-id" name="platformStoreId" required placeholder="例如：GS1234567" className={inputClass} />
              <label htmlFor="store-proxy-url" className="mt-3 block text-xs font-medium">固定美国住宅代理</label>
              <input id="store-proxy-url" name="proxyUrl" type="url" required placeholder="例如：http://127.0.0.1:7903" className={inputClass} />
              <button className="mt-4 rounded-full bg-[#c24b61] px-4 py-2.5 text-xs font-semibold text-white">创建并连接 SHEIN 店铺</button>
            </form>
            <aside className="border-t border-[#e2cfd0] bg-[#fff0e7] p-5 sm:p-6 lg:border-l lg:border-t-0">
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#835c71]">Isolation rule</p>
              <p className="mt-3 font-[Iowan_Old_Style,Songti_SC,serif] text-2xl leading-tight">一店一 Profile + IP</p>
              <p className="mt-3 text-sm leading-6 text-[#835c71]">同时连接多家店时，浏览器会打开独立窗口，不共享 Cookie、LocalStorage、缓存或代理配置。</p>
            </aside>
          </section>

          <section className="mt-5 rounded-[1.75rem] border border-[#e2cfd0] bg-white p-5 sm:p-6">
            <div className="flex items-baseline justify-between border-b border-[#e2cfd0] pb-4"><h2 className="text-lg font-semibold">已管理店铺</h2><span className="font-mono text-xs text-[#835c71]">{String(data.stores.length).padStart(2, "0")}</span></div>
            {data.stores.length ? <div className="mt-4 grid gap-3 lg:grid-cols-2">{data.stores.map((store) => <StoreCard key={store.storeId} store={store} ziniaoStores={ziniao.stores} ziniaoAvailable={ziniao.available} activeProvider={browserSettings?.activeProvider ?? "cloak"} />)}</div> : <p className="mt-4 rounded-2xl bg-[#fff0e7] p-4 text-sm text-[#835c71]">还没有店铺。先填写 SHEIN 店铺唯一 ID，然后在打开的专属窗口完成登录。</p>}
          </section>
        </>}
      </div>
    </main>
  );
}

function StoreCard({ store, ziniaoStores, ziniaoAvailable, activeProvider }: {
  store: ManagedStore;
  ziniaoStores: ZiniaoStoreOption[];
  ziniaoAvailable: boolean;
  activeProvider: "cloak" | "ziniao";
}) {
  const binding = store.browserBindings?.ziniao;
  const recoveryLabel = store.connectionRecovery
    ? publicationAttemptReasonLabel(store.connectionRecovery.detailCode ?? undefined)
      || statusLabel(store.connectionRecovery.status)
    : "";
  return <article className="rounded-2xl border border-[#efd6d5] p-4">
    <div className="flex items-start justify-between gap-3"><div><p className="font-medium">{store.name}</p><p className="mt-1 text-xs text-[#835c71]">{platformLabel(store.platform)} · {store.platformStoreId}</p><p className="mt-1 text-xs text-[#835c71]">当前：{activeProvider === "ziniao" ? `紫鸟${binding ? ` · ${binding.externalStoreName}` : " · 未绑定"}` : "CloakBrowser"}</p></div><span className="rounded-full bg-[#fff0e7] px-2.5 py-1 font-mono text-[10px] text-[#7b283a]">{statusLabel(store.connectionStatus)}</span></div>
    {recoveryLabel ? <p className="mt-3 border-l-4 border-[#e47a55] bg-[#fff0e7] px-3 py-2 text-xs leading-5 text-[#7b283a]">{recoveryLabel}</p> : null}
    <form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/proxy?returnTo=/stores`} method="post" className="mt-4 flex gap-2">
      <input name="proxyUrl" type="url" required defaultValue={store.proxyUrl ?? ""} aria-label={`${store.name} 固定美国住宅代理`} placeholder="http://127.0.0.1:7903" className="min-w-0 flex-1 rounded-full border border-[#e2cfd0] bg-white px-3 py-2 text-xs" />
      <button className="rounded-full border border-[#cbaeb5] px-3 py-2 text-xs font-semibold">保存代理</button>
    </form>
    <form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/browser-binding?returnTo=/stores`} method="post" className="mt-4 flex gap-2">
      <select name="externalStoreId" required disabled={!ziniaoAvailable} defaultValue={binding?.externalStoreId ?? ""} className="min-w-0 flex-1 rounded-full border border-[#e2cfd0] bg-white px-3 py-2 text-xs">
        <option value="">选择紫鸟 SHEIN 店铺</option>
        {ziniaoStores.map((option) => <option key={option.externalStoreId} value={option.externalStoreId}>{option.name}</option>)}
      </select>
      <button disabled={!ziniaoAvailable} className="rounded-full border border-[#cbaeb5] px-3 py-2 text-xs font-semibold disabled:opacity-40">绑定</button>
    </form>
    <div className="mt-4 flex flex-wrap gap-2"><form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/connect?returnTo=/stores`} method="post"><button disabled={activeProvider === "cloak" && !store.proxyUrl} className="rounded-full border border-[#c24b61] px-3 py-2 text-xs font-semibold text-[#7b283a] disabled:cursor-not-allowed disabled:opacity-40">{activeProvider === "cloak" && !store.proxyUrl ? "先保存代理" : store.connectionStatus === "connected" ? "重新验证" : "连接 / 登录"}</button></form><form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/delete?returnTo=/stores`} method="post"><button className="rounded-full border border-[#e2cfd0] px-3 py-2 text-xs font-semibold text-[#7b283a]">删除店铺</button></form></div>
  </article>;
}

const inputClass = "mt-3 block w-full rounded-xl border border-[#e2cfd0] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#c24b61] focus:ring-2 focus:ring-[#c24b61]/15";
