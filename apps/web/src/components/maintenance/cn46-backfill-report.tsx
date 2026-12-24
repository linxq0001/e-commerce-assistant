"use client";

import { Button } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";

export const terminalStatuses = new Set(["completed", "failed", "stopped"]);

export interface BackfillTotals {
  total: number;
  succeeded: number;
  reviewing: number;
  skipped: number;
  failed: number;
  resultUnknown: number;
  stopped: number;
  pending: number;
}

export interface BackfillTask {
  taskId: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  totals: BackfillTotals;
  stores: Array<{
    storeId: string;
    name: string;
    order: number;
    status: string;
    expectedCount: number | null;
    scannedAt: string | null;
    reason: string | null;
    totals: BackfillTotals;
  }>;
  products: Array<{
    storeId: string;
    spu: string;
    itemCode: string;
    title: string | null;
    status: string;
    reasonCode: string | null;
    reason: string | null;
    receipt: string | null;
    submittedAt: string | null;
    source: {
      colors?: Array<{
        color: string;
        skc: string;
        cn32?: {
          price?: string;
          package?: {
            weightGrams?: number;
            dimensionsCm?: { length?: number; width?: number; height?: number };
            unit?: string;
          };
        };
        sizePackages?: Array<{
          size?: string;
          package?: {
            weightGrams?: number;
            dimensionsCm?: { length?: number; width?: number; height?: number };
            unit?: string;
          };
        }>;
      }>;
    } | null;
    target: {
      colors?: Array<{
        color: string;
        skc: string;
        price: string;
        package: {
          weightGrams: number;
          dimensionsCm: { length: number; width: number; height: number };
          unit: string;
        };
        warehouse: { name: string; inventory: number };
      }>;
    } | null;
    verification: {
      productStatus: string;
      colors?: Array<{
        color: string;
        skc?: string;
        price?: string;
        package?: Array<string | number | undefined>;
        warehouse?: { name: string; inventory?: string | number };
      }>;
    } | null;
  }>;
}

export function TaskReport({ task, starting, stopping, onResume, onStop }: {
  task: BackfillTask;
  starting: boolean;
  stopping: boolean;
  onResume: () => void;
  onStop: () => void;
}) {
  const canStop = !terminalStatuses.has(task.status) && task.status !== "stop_requested";
  return (
    <section className="mt-7">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><p className="garden-caption text-[var(--garden-muted)]">任务状态</p><h2 className="mt-1 text-2xl font-semibold">{taskStatusLabel(task.status)}</h2></div>
        <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 text-sm tabular-nums text-[var(--garden-muted)]">
          <span>成功 {task.totals.succeeded}</span><span>审核中 {task.totals.reviewing}</span>
          <span>跳过 {task.totals.skipped}</span><span>失败 {task.totals.failed}</span>
          <span>已停止 {task.totals.stopped}</span><span>结果未知 {task.totals.resultUnknown}</span>
          <span>待处理 {task.totals.pending}</span>
          {task.status === "waiting_connection" ? <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={starting}
            onClick={onResume}
          >{starting ? "正在继续…" : "继续任务"}</Button> : null}
          {!terminalStatuses.has(task.status) ? <Button
            type="button"
            variant="danger"
            size="sm"
            disabled={!canStop || stopping}
            onClick={onStop}
          >{stopping || task.status === "stop_requested" ? "正在停止…" : "停止任务"}</Button> : null}
        </div>
      </div>
      <div className="mt-5 space-y-6">
        {task.stores.map((store) => {
          const products = task.products.filter((product) => product.storeId === store.storeId);
          return <section key={store.storeId} className="border-t border-[var(--garden-border)] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-lg font-semibold">{store.name}</h3>
              <p className="text-xs text-[var(--garden-muted)]">
                {store.expectedCount === null ? "等待扫描" : `已扫描 ${store.expectedCount} 款`} · {taskStatusLabel(store.status)}
              </p>
            </div>
            <p className="mt-1 text-xs tabular-nums text-[var(--garden-muted)]">
              成功 {store.totals.succeeded} · 审核中 {store.totals.reviewing} · 跳过 {store.totals.skipped} ·
              失败 {store.totals.failed} · 已停止 {store.totals.stopped} · 结果未知 {store.totals.resultUnknown} · 待处理 {store.totals.pending}
            </p>
            {store.reason ? <p className="mt-2 text-sm text-rose-700">{store.reason}</p> : null}
            {products.length ? <DataTableContainer className="mt-3">
              <table className="w-full min-w-[760px] border-collapse text-left text-sm">
                <thead className="bg-black/[0.025] text-xs text-[var(--garden-muted)]"><tr>
                  <th className="px-3 py-2 font-medium">货号</th><th className="px-3 py-2 font-medium">SPU</th>
                  <th className="px-3 py-2 font-medium">状态</th><th className="px-3 py-2 font-medium">说明</th>
                  <th className="px-3 py-2 font-medium">提交时间</th>
                </tr></thead>
                <tbody>{products.map((product) => <tr key={product.spu} className="border-t border-[var(--garden-border)]">
                  <td className="px-3 py-2.5 font-medium">{product.itemCode}</td>
                  <td className="px-3 py-2.5 font-mono text-xs">{product.spu}</td>
                  <td className="px-3 py-2.5"><Status status={product.status} /></td>
                  <td className="max-w-md px-3 py-2.5 text-[var(--garden-muted)]">
                    <p>{product.reason || "—"}</p>
                    {product.receipt && product.receipt !== product.reason
                      ? <p className="mt-1">平台回执：{product.receipt}</p>
                      : null}
                    <ProductPlanDetails product={product} />
                  </td>
                  <td className="px-3 py-2.5 text-xs tabular-nums text-[var(--garden-muted)]">{product.submittedAt ? formatBeijingDateTime(product.submittedAt) : "—"}</td>
                </tr>)}</tbody>
              </table>
            </DataTableContainer> : <p className="mt-3 text-sm text-[var(--text-muted)]">尚未读取商品。</p>}
          </section>;
        })}
      </div>
    </section>
  );
}

function ProductPlanDetails({ product }: { product: BackfillTask["products"][number] }) {
  const targets = product.target?.colors ?? [];
  if (!targets.length) return null;
  return <details className="mt-2 text-xs text-[var(--garden-plum)]">
    <summary className="cursor-pointer select-none">查看逐色 CN32 → CN46 明细</summary>
    <div className="mt-2 space-y-2 border-l border-[var(--garden-border)] pl-3">
      {targets.map((target) => {
        const source = product.source?.colors?.find((color) => color.color === target.color);
        const sourcePackage = findSourcePackage(source);
        const actual = product.verification?.colors?.find((color) => color.color === target.color);
        return <div key={`${target.color}-${target.skc}`}>
          <p className="font-medium">{target.color} · {target.skc}</p>
          <p className="mt-0.5 text-[var(--garden-muted)]">
            CN32 售价 {source?.cn32?.price || "缺失"}，{sourcePackage.label} {formatPackage(sourcePackage.package)}
          </p>
          <p className="text-[var(--garden-muted)]">
            CN46 售价 {target.price}，包装 {formatPackage(target.package)}，{target.warehouse.name} 库存 {target.warehouse.inventory}
          </p>
          {actual ? <p className="text-[var(--garden-muted)]">
            实际核验：售价 {actual.price ?? "?"}，包装 {formatObservedPackage(actual.package)}，
            {actual.warehouse?.name ?? target.warehouse.name} 库存 {actual.warehouse?.inventory ?? "?"}
          </p> : null}
        </div>;
      })}
    </div>
  </details>;
}

function findSourcePackage(
  source: NonNullable<NonNullable<BackfillTask["products"][number]["source"]>["colors"]>[number] | undefined,
): {
  label: string;
  package: NonNullable<NonNullable<typeof source>["cn32"]>["package"];
} {
  for (const entry of source?.sizePackages ?? []) {
    const pkg = entry.package;
    const dims = pkg?.dimensionsCm;
    if (
      pkg?.weightGrams && pkg.weightGrams > 0
      && dims?.length && dims.length > 0
      && dims.width && dims.width > 0
      && dims.height && dims.height > 0
    ) {
      return { label: entry.size ? `${entry.size} 包装` : "来源包装", package: pkg };
    }
  }
  return { label: "CN32 包装", package: source?.cn32?.package };
}

function formatBeijingDateTime(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "short",
    timeStyle: "medium",
    timeZone: "Asia/Shanghai",
  }).format(new Date(value));
}

function formatObservedPackage(value: Array<string | number | undefined> | undefined): string {
  if (!value) return "未核验";
  return `${value[0] ?? "?"}g / ${value[1] ?? "?"}×${value[2] ?? "?"}×${value[3] ?? "?"}cm`;
}

function formatPackage(value: {
  weightGrams?: number;
  dimensionsCm?: { length?: number; width?: number; height?: number };
  unit?: string;
} | undefined): string {
  if (!value) return "缺失";
  const dimensions = value.dimensionsCm;
  return `${value.weightGrams ?? "?"}g / ${dimensions?.length ?? "?"}×${dimensions?.width ?? "?"}×${dimensions?.height ?? "?"}${value.unit ?? "cm"}`;
}

function Status({ status }: { status: string }) {
  const tone = status === "succeeded" ? "bg-emerald-100 text-emerald-800"
    : status === "reviewing" ? "bg-amber-100 text-amber-800"
      : status === "failed" || status === "result_unknown" ? "bg-rose-100 text-rose-800"
        : "bg-stone-100 text-stone-700";
  return <span className={`inline-flex rounded px-2 py-1 text-xs font-medium ${tone}`}>{taskStatusLabel(status)}</span>;
}

function taskStatusLabel(status: string): string {
  return ({ queued: "排队中", running: "执行中", completed: "已完成", waiting_connection: "等待连接", stop_requested: "正在停止", stopped: "已停止", succeeded: "成功", reviewing: "审核中", skipped: "跳过", failed: "失败", result_unknown: "结果未知" } as Record<string, string>)[status] ?? status;
}
