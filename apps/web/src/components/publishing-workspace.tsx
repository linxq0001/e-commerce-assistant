import Link from "next/link";
import { PublishingCenterSubnav } from "@/components/navigation/domain-subnav";
import { PublishingBackupActions } from "@/components/publishing/backup-actions";
import { AlertBanner } from "@/components/ui/alert-banner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageShell } from "@/components/ui/page-shell";
import { PaginationNav } from "@/components/ui/pagination-nav";
import type { ManagementParams, PublicationConsoleData } from "@/lib/publication-console-client";
import { compactInputControlClass, compactSelectControlClass } from "./ui/form-field";
import { publicationEligibilityLabel, publicationEligibilityLabels, publicationStepLabels } from "./publishing-ui-labels";
import { stages } from "@/lib/first-listing-progress";
import { PublicationTaskConsole } from "./publication-task-console";

const defaultPageSize = 20;
const allowedPageSizes = [10, 20, 50, 100, 200] as const;

function parsePageSize(raw?: string): number {
  const parsed = Number(raw);
  return (allowedPageSizes as readonly number[]).includes(parsed) ? parsed : defaultPageSize;
}

export function PublishingWorkspace({
  data,
  params = {},
  attemptId,
  success,
  error,
}: {
  data: PublicationConsoleData;
  params?: ManagementParams;
  attemptId?: string;
  success?: string;
  error?: string;
}) {
  const records = params.view === "records";
  const currentPage = data.page ?? 1;
  const pageSize = data.pageSize ?? parsePageSize(params.limit);
  const totalCount = data.total ?? data.tasks.length;
  const pageCount = Math.max(1, Math.ceil(totalCount / pageSize));
  const { eligibility } = data;
  const paginationHiddenFields = (["tab", "platform", "storeId", "productCode", "result", "stage", "range"] as const)
    .flatMap((key) => (params[key] ? [{ name: key, value: params[key] }] : []));
  const url = (changes: ManagementParams) => {
    const query = new URLSearchParams();
    const filters = { ...params, attemptId: "", success: "", error: "", ...changes };
    for (const [key, value] of Object.entries(filters)) if (value && key !== "query") query.set(key, value);
    return (filters.view === "records" ? "/publishing/history" : "/publishing") + (query.size ? "?" + query : "");
  };
  const banners = (
    <>
      {success ? <AlertBanner tone="success">{success}</AlertBanner> : null}
      {error ? <AlertBanner tone="danger">{error}</AlertBanner> : null}
    </>
  );

  return (
    <PageShell
      eyebrow="发布与履约"
      title="发布管理"
      description={data.available ? `共 ${data.total ?? data.tasks.length} ${records ? "条记录" : "款商品"}` : ""}
      subnav={<PublishingCenterSubnav />}
      actions={
        <details className="relative">
          <summary className={`${buttonVariants({ variant: "outline" })} cursor-pointer list-none`}>更多操作 ▾</summary>
          <PublishingBackupActions />
        </details>
      }
      banner={success || error ? banners : undefined}
    >
      {!data.available ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>发布工作区暂不可用</CardTitle>
              <CardDescription>启动 publishing-service 后刷新本页。采集工作台仍可独立使用。</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <Link href="/collection" prefetch={false} className={buttonVariants({ variant: "outline" })}>
              打开采集工作台
            </Link>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          <nav className="flex flex-wrap items-center justify-between gap-2 text-sm" aria-label="发布视图">
            <div className="flex rounded-lg border border-[var(--border-default)] bg-white p-1">
              {(["products", "records"] as const).map(view => (
                <Link key={view} prefetch={false} href={url({ view, page: "", range: "", tab: "" })}
                  aria-current={records === (view === "records") ? "page" : undefined}
                  className="rounded-md px-3 py-1.5 aria-[current=page]:bg-[var(--accent-ink)] aria-[current=page]:text-white">
                  {view === "products" ? "按商品查看" : "按发布记录查看"}
                </Link>
              ))}
            </div>
            <div className="flex w-full justify-between text-xs sm:w-auto sm:gap-1 sm:text-sm">
              {Object.entries({ all: "全部", ready_to_list: "待上架", attention: "待处理", active: "进行中", done: "已完成", ended: "已结束" }).map(([key, label]) => (
                <Link key={key} href={url({ tab: key, page: "" })} prefetch={false}
                  aria-current={(params.tab || "all") === key ? "page" : undefined}
                  className="rounded-md px-1 py-2 sm:px-2 hover:bg-white aria-[current=page]:bg-white aria-[current=page]:font-semibold aria-[current=page]:text-[var(--accent-brand)]">
                  {label} <span className="text-xs tabular-nums">{data.counts?.[key]}</span>
                </Link>
              ))}
            </div>
          </nav>
          <form method="get" action={records ? "/publishing/history" : "/publishing"}
            className="grid grid-cols-2 gap-2 rounded-lg border border-[var(--border-default)] bg-white p-2 md:grid-cols-3 xl:grid-cols-[1fr_1.3fr_1.25fr_1fr_1fr_1.2fr_auto] [&>*]:min-w-0">
            <input type="hidden" name="tab" value={params.tab || "all"} />
            {params.limit ? <input type="hidden" name="limit" value={params.limit} /> : null}
            <select aria-label="目标平台" name="platform" defaultValue={params.platform ?? ""} className={compactSelectControlClass}>
              <option value="">全部平台</option><option value="shein-us-marketplace">SHEIN US</option><option value="aliexpress-global">AliExpress</option>
            </select>
            <select aria-label="目标店铺" name="storeId" defaultValue={params.storeId ?? ""} className={compactSelectControlClass}>
              <option value="">全部店铺</option>
              {data.stores?.map(store => <option key={store.storeId} value={store.storeId}>{store.name}</option>)}
            </select>
            <input aria-label="商品货号" name="productCode" defaultValue={params.productCode ?? ""} placeholder="输入精确货号" title="去掉首尾空白后精确匹配，区分大小写" className={compactInputControlClass} />
            <select aria-label="发布结果" name="result" defaultValue={params.result ?? ""} className={compactSelectControlClass}>
              {Object.entries({ "": "全部结果", published: "已发布", platform_processing: "平台处理中", result_unknown: "结果未知", rejected: "审核拒绝", failed: "发布失败", cancelled: "已结束" }).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <select aria-label="具体阶段" name="stage" defaultValue={params.stage ?? ""} className={compactSelectControlClass}>
              <option value="">全部阶段</option>
              {Object.entries({ queued: "排队中", paused: "已暂停", awaiting_connection: "等待登录", awaiting_upload_authorization: "等待授权", awaiting_manual_submit: "等待人工提交", ...publicationStepLabels, ...Object.fromEntries(stages.map(([id,label]) => [id,label])) }).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <select aria-label="时间范围" name="range" defaultValue={params.range || (records ? "all" : "daily")} className={compactSelectControlClass}>
              <option value="daily">近24小时及未结</option><option value="day">最近24小时</option><option value="all">全部时间</option><option value="archived">已归档</option>
            </select>
            <Button size="sm" className="col-span-full xl:col-span-1" variant="primary" type="submit">筛选</Button>
          </form>
          {eligibility ? (
            <section className="wrap-anywhere rounded-lg border border-[#e2cfd0] bg-[#fff0e7] p-3">
              <h2 className="text-lg font-semibold">发布资格 · {eligibility.productCode}</h2>
              <p className="mt-1 text-xs leading-5 text-[#835c71]">
                只表达本地历史和活动任务造成的限制，不代表店铺已连接、草稿完整或平台规则预检通过。
              </p>
              <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {eligibility.items.map((item) => (
                  <li key={item.storeId} className="rounded-md bg-white p-2">
                    <p className="truncate font-medium">{item.storeName}</p>
                    <p className="mt-1 text-sm text-[#7b283a]">{publicationEligibilityLabel(item.code)}</p>
                    {/* 已知状态用中文文案；未知状态原样透出，不编造含义。 */}
                    {publicationEligibilityLabels[item.code] ? null : (
                      <p className="mt-1 text-xs leading-5 text-[#835c71]">{item.code} · {item.reason}</p>
                    )}
                    {item.historyId ? (
                      <a
                        href={url({ attemptId: item.historyId })}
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

          <PublicationTaskConsole initialTasks={data.tasks} initialAttemptId={attemptId} records={records} data={{ ...(data.selected ? { selected: data.selected } : {}), ...(data.timeline ? { timeline: data.timeline } : {}) }} />
          {totalCount > 0 || currentPage > 1 ? (
            <PaginationNav
              variant="standalone"
              ariaLabel="发布管理分页"
              page={currentPage}
              pageCount={pageCount}
              pageSize={pageSize}
              totalCount={totalCount}
              itemUnit={records ? "条" : "款"}
              formAction={records ? "/publishing/history" : "/publishing"}
              sizeSelectId="publishing-page-size"
              hiddenFields={paginationHiddenFields}
            />
          ) : null}
        </div>
      )}
    </PageShell>
  );
}
