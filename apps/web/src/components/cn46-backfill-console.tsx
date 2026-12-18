"use client";

import { useEffect, useState } from "react";
import { AlertBanner } from "@/components/ui/alert-banner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTableContainer } from "@/components/ui/data-table";
import { checkboxControlClass } from "@/components/ui/form-field";
import { PageShell } from "@/components/ui/page-shell";

const stores = ["鞋05", "鞋04", "鞋03", "鞋02", "鞋01"];
const activePollingStatuses = new Set(["queued", "running", "stop_requested"]);
const terminalStatuses = new Set(["completed", "failed", "stopped"]);

interface Totals {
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
  totals: Totals;
  stores: Array<{
    storeId: string;
    name: string;
    order: number;
    status: string;
    expectedCount: number | null;
    scannedAt: string | null;
    reason: string | null;
    totals: Totals;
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

type BackfillFetch = (input: string, init?: RequestInit) => Promise<Pick<Response, "ok" | "json">>;

export async function createCn46BackfillTask(
  request: BackfillFetch,
  idempotencyKey: string,
): Promise<BackfillTask> {
  const response = await request("/api/maintenance/cn46-backfills", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
    body: JSON.stringify({ storeNames: stores }),
  });
  const body = await response.json() as { task?: BackfillTask; detail?: string };
  if (!response.ok || !body.task) throw new Error(body.detail || "无法启动补码任务。");
  return body.task;
}

export async function readCn46BackfillTask(
  request: BackfillFetch,
  taskId: string,
): Promise<BackfillTask> {
  const response = await request(`/api/maintenance/cn46-backfills/${encodeURIComponent(taskId)}`);
  const body = await response.json() as { task?: BackfillTask; detail?: string };
  if (!response.ok || !body.task) throw new Error(body.detail || "无法读取任务进度。");
  return body.task;
}

export async function stopCn46BackfillTask(
  request: BackfillFetch,
  taskId: string,
): Promise<BackfillTask> {
  const response = await request(
    `/api/maintenance/cn46-backfills/${encodeURIComponent(taskId)}/stop`,
    { method: "POST" },
  );
  const body = await response.json() as { task?: BackfillTask; detail?: string };
  if (!response.ok || !body.task) throw new Error(body.detail || "无法停止任务。");
  return body.task;
}

export function Cn46BackfillConsole({ initialTask = null }: { initialTask?: BackfillTask | null } = {}) {
  const [confirmed, setConfirmed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [task, setTask] = useState<BackfillTask | null>(initialTask);
  const [error, setError] = useState("");
  const taskId = task?.taskId;
  const currentTaskStatus = task?.status;
  const taskActive = Boolean(task) && !terminalStatuses.has(currentTaskStatus ?? "");

  useEffect(() => {
    if (!taskId || !currentTaskStatus || !activePollingStatuses.has(currentTaskStatus)) return;
    let cancelled = false;
    let timeout: number | undefined;
    const poll = async () => {
      let nextStatus = currentTaskStatus;
      try {
        const nextTask = await readCn46BackfillTask(fetch, taskId);
        if (!cancelled) {
          nextStatus = nextTask.status;
          setError("");
          setTask(nextTask);
        }
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "无法读取任务进度。");
      } finally {
        if (!cancelled && activePollingStatuses.has(nextStatus)) {
          timeout = window.setTimeout(poll, 2_000);
        }
      }
    };
    timeout = window.setTimeout(poll, 1_000);
    return () => {
      cancelled = true;
      if (timeout) window.clearTimeout(timeout);
    };
  }, [taskId, currentTaskStatus]);

  async function start() {
    if (!confirmed || starting) return;
    setStarting(true);
    setError("");
    try {
      setTask(await createCn46BackfillTask(fetch, crypto.randomUUID()));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法启动补码任务。");
    } finally {
      setStarting(false);
    }
  }

  async function stop() {
    if (!task || terminalStatuses.has(task.status) || stopping) return;
    setStopping(true);
    setError("");
    try {
      setTask(await stopCn46BackfillTask(fetch, task.taskId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法停止任务。");
    } finally {
      setStopping(false);
    }
  }

  async function resume() {
    if (!task || task.status !== "waiting_connection" || starting) return;
    setStarting(true);
    setError("");
    try {
      setTask(await createCn46BackfillTask(fetch, crypto.randomUUID()));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法继续补码任务。");
    } finally {
      setStarting(false);
    }
  }

  return (
    <PageShell
      eyebrow="平台商品维护"
      title="补齐 CN46"
      description="按鞋05、鞋04、鞋03、鞋02、鞋01依次检查全部已上架商品。已有 CN46 的商品自动跳过。"
      banner={error ? <AlertBanner tone="danger">{error}</AlertBanner> : undefined}
    >
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>执行规则</CardTitle>
            <Button
              type="button"
              variant="primary"
              disabled={!confirmed || starting || taskActive}
              onClick={() => void start()}
            >
              {starting ? "正在启动…" : taskActive ? "任务进行中" : "开始补码"}
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
              <Rule label="价格" value="固定填写 99" />
              <Rule label="包装" value="复制 CN32 或已有完整尺码的含包装重量和长宽高" />
              <Rule label="库存" value="每个颜色 CN46 为 1" />
              <Rule label="仓库" value="CN32 库存最多仓，并列取首个" />
            </dl>
            <label className="flex items-start gap-2.5 text-sm text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
                disabled={taskActive}
                className={`${checkboxControlClass} mt-0.5`}
              />
              <span>我已核对目标店铺和规则，允许系统逐款提交符合条件的 CN46。</span>
            </label>
          </CardContent>
        </Card>

        {task ? <TaskReport
          task={task}
          starting={starting}
          stopping={stopping}
          onResume={() => void resume()}
          onStop={() => void stop()}
        /> : null}
      </div>
    </PageShell>
  );
}

function Rule({ label, value }: { label: string; value: string }) {
  return <div className="flex gap-3"><dt className="w-12 shrink-0 text-[var(--garden-muted)]">{label}</dt><dd>{value}</dd></div>;
}

function TaskReport({ task, starting, stopping, onResume, onStop }: {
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
