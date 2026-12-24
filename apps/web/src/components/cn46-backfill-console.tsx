"use client";

import { useEffect, useState } from "react";
import { AlertBanner } from "@/components/ui/alert-banner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { checkboxControlClass } from "@/components/ui/form-field";
import { PageShell } from "@/components/ui/page-shell";
import {
  TaskReport,
  terminalStatuses,
  type BackfillTask,
} from "@/components/maintenance/cn46-backfill-report";

export type { BackfillTask };

const stores = ["鞋05", "鞋04", "鞋03", "鞋02", "鞋01"];
const activePollingStatuses = new Set(["queued", "running", "stop_requested"]);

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
