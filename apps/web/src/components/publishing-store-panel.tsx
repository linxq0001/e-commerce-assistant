import type { PublishingWorkspaceData } from "@/lib/publishing-service-client";
import { platformLabel } from "./publishing-ui-labels";

export function PublishingStorePanel({ stores }: { stores: PublishingWorkspaceData["stores"] }) {
  if (!stores.length) return null;
  return (
    <section className="mt-5 rounded-[1.75rem] border border-[#e2cfd0] bg-white p-5 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">店铺连接与规则</h2>
        <a href="#add-store" className="rounded-full bg-[#351b35] px-3 py-2 text-xs font-semibold text-white">创建新店铺</a>
      </div>
      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        {stores.map((store) => (
          <div key={store.storeId} className="rounded-2xl border border-[#efd6d5] p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-medium">{store.name}</p>
                <p className="text-xs text-[#835c71]">{platformLabel(store.platform)} · {store.platformStoreId}</p>
              </div>
              <form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/connect`} method="post">
                <button className="rounded-full border border-[#c24b61] px-3 py-2 text-xs font-semibold text-[#7b283a]">{store.connectionStatus === "connected" ? "重新验证" : "连接 / 登录"}</button>
              </form>
            </div>
            <form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/rules`} method="post" className="mt-3 flex gap-2">
              <input name="categoryId" required placeholder="末级类目 ID" className="min-w-0 flex-1 rounded-full border border-[#e2cfd0] px-3 py-2 text-xs outline-none focus:border-[#c24b61]" />
              <button className="rounded-full bg-[#351b35] px-3 py-2 text-xs font-semibold text-white">读取规则</button>
            </form>
            <details className="mt-3">
              <summary className="cursor-pointer text-xs font-semibold text-[#7b283a]">店铺发布默认值</summary>
              <form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/defaults`} method="post" className="mt-2 grid gap-2 sm:grid-cols-2">
                {[
                  ["shipFrom", "发货地"], ["warehouse", "仓库"], ["currency", "币种"],
                  ["logisticsTemplate", "物流模板"], ["serviceTemplate", "服务模板"],
                ].map(([name, label]) => (
                  <input key={name} name={name} required defaultValue={store.defaults[name!] ?? ""} placeholder={label} className="rounded-full border border-[#e2cfd0] px-3 py-2 text-xs outline-none focus:border-[#c24b61]" />
                ))}
                <button className="w-fit rounded-full bg-[#c24b61] px-3 py-2 text-xs font-semibold text-white">保存默认值</button>
              </form>
            </details>
          </div>
        ))}
      </div>
    </section>
  );
}
