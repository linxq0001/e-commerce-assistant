import Link from "next/link";
import Image from "next/image";
import { loadPublicationHistory } from "@/lib/publication-console-client";
import { PublicationHistoryDelete } from "@/components/publication-history-delete";
import {
  formatDate,
  platformLabel,
  publicationEligibilityLabel,
  publicationEligibilityLabels,
  publicationResultTone,
  statusLabel,
} from "@/components/publishing-ui-labels";

export const dynamic = "force-dynamic";

type HistorySearchParams = {
  platform?: string;
  storeId?: string;
  productCode?: string;
  result?: string;
  page?: string;
  success?: string;
  error?: string;
};

const resultOptions = [
  ["", "全部结果"],
  ["published", "已发布"],
  ["platform_processing", "平台处理中"],
  ["result_unknown", "结果未知"],
  ["rejected", "审核拒绝"],
  ["failed", "发布失败"],
  ["cancelled", "已结束"],
] as const;

export default async function PublishingHistoryPage({
  searchParams,
}: {
  searchParams?: Promise<HistorySearchParams>;
} = {}) {
  const params = await (searchParams ?? Promise.resolve<HistorySearchParams>({}));
  const data = await loadPublicationHistory({
    ...(params.platform ? { platform: params.platform } : {}),
    ...(params.storeId ? { storeId: params.storeId } : {}),
    ...(params.productCode ? { productCode: params.productCode } : {}),
    ...(params.result ? { result: params.result } : {}),
    ...(params.page ? { page: params.page } : {}),
  });
  const visibleHistoryIds = new Set(data.records.map((record) => record.historyId));
  return (
    <main className="garden-page min-h-screen bg-[#f9f0ed] px-4 py-6 text-[#351b35] sm:px-8 sm:py-10">
      <div className="mx-auto max-w-7xl">
        <header className="flex flex-col gap-5 border-b border-[#e2cfd0] pb-7 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-[#835c71]">Publication history</p>
            <h1 className="mt-2 font-[Iowan_Old_Style,Songti_SC,serif] text-4xl tracking-[-0.05em] sm:text-6xl">发布历史</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-[#835c71]">
              一条记录还原一次店铺发布：从来源商品、开始与结束时间，到最终结果和失败原因。
            </p>
          </div>
          <Link href="/publishing" className="inline-flex min-h-10 items-center justify-center rounded-full border border-[#cbaeb5] px-4 text-sm font-semibold">
            返回发布调度台
          </Link>
        </header>

        {params.success ? <p className="mt-6 border-l-4 border-[#c24b61] bg-white px-4 py-3 text-sm">{params.success}</p> : null}
        {params.error ? <p className="mt-6 border-l-4 border-[#e47a55] bg-white px-4 py-3 text-sm text-[#7b283a]">{params.error}</p> : null}

        {!data.available ? (
          <section className="mt-8 border-l-4 border-[#e47a55] bg-white p-6 shadow-sm">
            <h2 className="mt-2 text-xl font-semibold">发布历史暂不可用</h2>
            <p className="mt-2 text-sm text-[#835c71]">启动 publishing-service 后刷新本页。</p>
          </section>
        ) : (
          <>
            <section className="mt-8 rounded-[1.75rem] border border-[#e2cfd0] bg-white p-5 sm:p-6">
              <h2 className="text-lg font-semibold">筛选</h2>
              <form method="get" action="/publishing/history" className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <label className="text-sm">
                  <span className="block text-xs text-[#835c71]">目标平台</span>
                  <select name="platform" defaultValue={params.platform ?? ""} className={fieldClass}>
                    <option value="">全部平台</option>
                    <option value="shein-us-marketplace">SHEIN US</option>
                    <option value="aliexpress-global">AliExpress</option>
                  </select>
                </label>
                <label className="text-sm">
                  <span className="block text-xs text-[#835c71]">目标店铺</span>
                  <select name="storeId" defaultValue={params.storeId ?? ""} className={fieldClass}>
                    <option value="">全部店铺</option>
                    {data.stores.map((store) => (
                      <option key={store.storeId} value={store.storeId}>{store.name}</option>
                    ))}
                  </select>
                </label>
                <label className="text-sm">
                  <span className="block text-xs text-[#835c71]">商品货号</span>
                  <input name="productCode" defaultValue={params.productCode ?? ""} placeholder="精确货号，例如 M59-82" className={fieldClass} />
                </label>
                <label className="text-sm">
                  <span className="block text-xs text-[#835c71]">发布结果</span>
                  <select name="result" defaultValue={params.result ?? ""} className={fieldClass}>
                    {resultOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                <div className="flex items-end">
                  <button className="w-full rounded-full bg-[#351b35] px-4 py-2.5 text-xs font-semibold text-white">筛选</button>
                </div>
              </form>
              <p className="mt-3 text-xs leading-5 text-[#835c71]">
                货号筛选按去掉首尾空白后的精确值匹配，不做大小写折叠或模糊合并。
              </p>
            </section>

            {data.eligibility ? (
              <section className="mt-6 rounded-[1.75rem] border border-[#e2cfd0] bg-[#fff0e7] p-5 sm:p-6">
                <h2 className="text-lg font-semibold">发布资格 · {data.eligibility.productCode}</h2>
                <p className="mt-1 text-xs leading-5 text-[#835c71]">
                  只表达本地历史和活动任务造成的限制，不代表店铺已连接、草稿完整或平台规则预检通过。
                </p>
                <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {data.eligibility.items.map((item) => (
                    <li key={item.storeId} className="rounded-2xl bg-white p-4">
                      <p className="truncate font-medium">{item.storeName}</p>
                      <p className="mt-1 text-sm text-[#7b283a]">{publicationEligibilityLabel(item.code)}</p>
                      {/* 已知状态用中文文案；未知状态原样透出，不编造含义。 */}
                      {publicationEligibilityLabels[item.code] ? null : (
                        <p className="mt-1 text-xs leading-5 text-[#835c71]">{item.code} · {item.reason}</p>
                      )}
                      {item.historyId && visibleHistoryIds.has(item.historyId) ? (
                        <a
                          href={`#history-${item.historyId}`}
                          className="mt-2 inline-block text-xs font-semibold text-[#c24b61] underline underline-offset-4"
                        >
                          查看对应历史
                        </a>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <section className="mt-6 rounded-[1.75rem] border border-[#e2cfd0] bg-white p-5 sm:p-6">
              <div className="flex items-baseline justify-between">
                <h2 className="text-lg font-semibold">发布记录</h2>
                <span className="font-mono text-xs text-[#835c71]">共 {data.total} 条</span>
              </div>
              {data.records.length ? (
                <>
                  <div className={historyGridClass + " hidden border-b border-[#e2cfd0] pb-3 text-xs text-[#835c71] lg:grid"}>
                    <span>商品</span>
                    <span>平台 / 结果</span>
                    <span>开始 / 结束</span>
                    <span className="text-right">操作</span>
                  </div>
                <ul className="divide-y divide-[#e2cfd0]">
                  {data.records.map((record) => (
                    <li
                      key={record.historyId}
                      id={`history-${record.historyId}`}
                      className={`${historyGridClass} scroll-mt-6 py-5 lg:items-start`}
                    >
                      <div className="flex min-w-0 items-start gap-4">
                        <ProductThumbnail record={record} />
                        <div className="min-w-0 pt-0.5">
                          <p className="truncate font-mono text-sm font-semibold text-[#351b35]">
                            {record.productCode || "无货号"}
                          </p>
                          <p className="mt-1 line-clamp-2 text-sm leading-5 text-[#5d3a5a]" title={record.title ?? undefined}>
                            {record.title ?? "无标题"}
                          </p>
                          {record.platformProductId ? (
                            <p className="mt-2 truncate font-mono text-[11px] text-[#835c71]" title={record.platformProductId}>
                              平台商品 ID · {record.platformProductId}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <span className={`inline-flex w-fit rounded-full px-2.5 py-1 text-xs font-semibold ${publicationResultTone(record.result)}`}>
                          {statusLabel(record.result)}
                        </span>
                        <p className="mt-3 text-xs text-[#835c71]">来源平台</p>
                        {record.sourceUrl ? (
                          <a
                            href={record.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-1 inline-flex items-center gap-1 font-mono text-xs font-semibold text-[#c24b61] underline decoration-[#ffc8b4] underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#c24b61]"
                          >
                            {sourcePlatformShortLabel(record.sourcePlatform)}
                            <span aria-hidden="true">↗</span>
                          </a>
                        ) : (
                          <span className="mt-1 block text-xs text-[#a28498]">
                            {record.sourcePlatform ? sourcePlatformShortLabel(record.sourcePlatform) : "来源不可用"}
                          </span>
                        )}
                        <p className="mt-3 truncate text-xs text-[#5d3a5a]" title={record.storeName}>
                          {platformLabel(record.platform)} · {record.storeName}
                        </p>
                      </div>
                      <dl className="relative grid gap-3 border-l border-[#e2cfd0] pl-4 text-xs text-[#835c71]">
                        <div className="relative">
                          <span className="absolute -left-[1.19rem] top-1 size-2 rounded-full bg-[#c24b61] ring-4 ring-white" aria-hidden="true" />
                          <dt>开始时间</dt>
                          <dd className="mt-1 font-mono leading-5 text-[#351b35]">{formatDate(record.startedAt)}</dd>
                        </div>
                        <div className="relative">
                          <span className="absolute -left-[1.19rem] top-1 size-2 rounded-full bg-[#cbaeb5] ring-4 ring-white" aria-hidden="true" />
                          <dt>结束时间</dt>
                          <dd className="mt-1 font-mono leading-5 text-[#351b35]">
                            {record.finishedAt ? formatDate(record.finishedAt) : "—"}
                          </dd>
                        </div>
                      </dl>
                      <PublicationHistoryDelete
                        historyId={record.historyId}
                        productCode={record.productCode}
                        storeName={record.storeName}
                        platformLabel={platformLabel(record.platform)}
                        platformProductId={record.platformProductId}
                        deletable={record.deletable}
                        result={statusLabel(record.result)}
                      />
                      {record.result === "failed" ? (
                        <FailureReason reason={record.failureReason} />
                      ) : null}
                    </li>
                  ))}
                </ul>
                </>
              ) : (
                <p className="mt-4 text-sm text-[#835c71]">没有符合条件的发布记录。</p>
              )}
              {data.page > 1 || data.hasMore ? (
                <nav className="mt-5 flex items-center justify-between" aria-label="发布历史分页">
                  <PageLink params={params} page={data.page - 1} disabled={data.page <= 1} label="上一页" />
                  <span className="text-xs text-[#835c71]">第 {data.page} 页</span>
                  <PageLink params={params} page={data.page + 1} disabled={!data.hasMore} label="下一页" />
                </nav>
              ) : null}
            </section>
          </>
        )}
      </div>
    </main>
  );
}

/** 列刻度：商品 / 平台与结果 / 时间轨道 / 操作。 */
const historyGridClass = "grid gap-x-6 gap-y-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(10rem,0.7fr)_minmax(12rem,0.8fr)_10rem]";

function ProductThumbnail({ record }: { record: Awaited<ReturnType<typeof loadPublicationHistory>>["records"][number] }) {
  if (!record.imageResourceRef) {
    return (
      <span className="grid size-20 shrink-0 place-items-center rounded-xl border border-dashed border-[#cbaeb5] bg-[#fffaf7] text-[11px] text-[#835c71]">
        暂无图
      </span>
    );
  }
  const src = `/api/collection/shared-products/${encodeURIComponent(record.sourceProductId)}/assets?ref=${encodeURIComponent(record.imageResourceRef)}`;
  return (
    <Image
      src={src}
      alt={record.title ? `${record.title} 商品图` : "商品图"}
      width={80}
      height={80}
      unoptimized
      loading="lazy"
      className="size-20 shrink-0 rounded-xl border border-[#e2cfd0] bg-[#fffaf7] object-cover"
    />
  );
}

function sourcePlatformShortLabel(platform: string | null) {
  const labels: Record<string, string> = {
    "1688": "1688",
    shein: "SHEIN",
    aliexpress: "AE",
  };
  return platform ? labels[platform] ?? platform.toUpperCase() : "来源";
}

function FailureReason({ reason }: { reason: string | null }) {
  const fallback = "未记录失败原因，请查看操作记录。";
  if (!reason) {
    return (
      <div className="rounded-xl border border-[#f0c3c7] bg-[#fff0e7] px-4 py-3 text-sm leading-6 text-[#7b283a] lg:col-span-full">
        <span className="font-semibold">失败原因</span>
        <span className="ml-2">{fallback}</span>
      </div>
    );
  }
  const entries = reason.split(",").map((entry) => entry.trim()).filter(Boolean);
  const isTechnicalValidationList = entries.length > 1 && entries.every((entry) =>
    /^(field|variant-(?:value|option)|sku[-:]|media:)/.test(entry));
  return (
    <div className="rounded-xl border border-[#f0c3c7] bg-[#fff0e7] px-4 py-3 text-sm leading-6 text-[#7b283a] lg:col-span-full">
      <span className="font-semibold">失败原因</span>
      <span className="ml-2">
        {isTechnicalValidationList ? `平台字段或规格校验未通过，共 ${entries.length} 项。` : reason}
      </span>
      {isTechnicalValidationList ? (
        <details className="mt-2 text-xs text-[#835c71]">
          <summary className="w-fit cursor-pointer font-semibold text-[#7b283a]">查看详细原因</summary>
          <p className="mt-2 break-all font-mono leading-5">{reason}</p>
        </details>
      ) : null}
    </div>
  );
}

function PageLink({
  params,
  page,
  disabled,
  label,
}: {
  params: HistorySearchParams;
  page: number;
  disabled: boolean;
  label: string;
}) {
  if (disabled) {
    return <span aria-disabled="true" className="text-xs text-[#cbaeb5]">{label}</span>;
  }
  const query = new URLSearchParams({ page: String(page) });
  for (const key of ["platform", "storeId", "productCode", "result"] as const) {
    const value = params[key];
    if (value) query.set(key, value);
  }
  return (
    <Link href={`/publishing/history?${query}`} className="text-xs font-semibold text-[#c24b61] underline underline-offset-4">
      {label}
    </Link>
  );
}

const fieldClass = "mt-1 w-full rounded-xl border border-[#cbaeb5] bg-[#fffaf7] px-3 py-2 text-sm text-[#351b35]";
