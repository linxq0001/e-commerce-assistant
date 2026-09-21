"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { PublicationTaskSummary } from "@/lib/publication-console-client";
import {
  formatDate,
  platformLabel,
  publicationAttemptReasonLabel,
  publicationFailureLabel,
  publicationStepLabel,
  publicationTaskEventLabel,
  publicationTaskGroupLabels,
  publicationTaskStatusLabel,
} from "./publishing-ui-labels";

const pollIntervalMs = 5_000;
const groupOrder: Array<PublicationTaskSummary["group"]> = ["running", "queued", "paused"];

/**
 * 只在页面可见且仍有非终态任务时轮询；切到后台或全部任务结束后停止请求。
 * 首期不引入 WebSocket 或服务端推送。
 */
export function shouldPollPublicationTasks(options: { visible: boolean; taskCount: number }): boolean {
  return options.visible && options.taskCount > 0;
}

export function PublicationTaskConsole({ initialTasks }: { initialTasks: PublicationTaskSummary[] }) {
  const [tasks, setTasks] = useState(initialTasks);
  const [selectedId, setSelectedId] = useState<string | undefined>(initialTasks[0]?.attemptId);
  const [error, setError] = useState<string | undefined>();
  const [pendingCommand, setPendingCommand] = useState<string | undefined>();

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/publishing/publication-tasks?limit=200", { cache: "no-store" });
      if (!response.ok) return;
      const body = await response.json() as { items?: PublicationTaskSummary[] };
      if (Array.isArray(body.items)) setTasks(body.items);
    } catch {
      // 轮询失败保持上一次结果，不打断正在看的进度。
    }
  }, []);

  useEffect(() => {
    if (!shouldPollPublicationTasks({ visible: document.visibilityState === "visible", taskCount: tasks.length })) {
      return;
    }
    const timer = setInterval(() => {
      if (shouldPollPublicationTasks({
        visible: document.visibilityState === "visible",
        taskCount: tasks.length,
      })) void refresh();
    }, pollIntervalMs);
    return () => clearInterval(timer);
  }, [refresh, tasks.length]);

  const selected = tasks.find((task) => task.attemptId === selectedId) ?? tasks[0];

  const runCommand = useCallback(async (
    attemptId: string,
    command: "pause" | "resume" | "cancel",
  ) => {
    setPendingCommand(`${attemptId}:${command}`);
    setError(undefined);
    try {
      const response = await fetch(
        `/api/publishing/publication-tasks/${encodeURIComponent(attemptId)}/${command}`,
        { method: "POST" },
      );
      const body = await response.json().catch(() => ({})) as {
        code?: string; detail?: string;
      } & Partial<PublicationTaskSummary>;
      if (!response.ok) {
        setError(publicationFailureLabel(body.code, body.detail));
        await refresh();
        return;
      }
      setTasks((current) => current.map((task) => task.attemptId === attemptId
        ? { ...task, ...body as PublicationTaskSummary }
        : task));
    } catch {
      setError("发布服务暂不可用，请稍后重试。");
    } finally {
      setPendingCommand(undefined);
    }
  }, [refresh]);

  const confirmAuthorization = useCallback(async (attemptId: string, challengeId: string) => {
    setPendingCommand(`${attemptId}:authorize`);
    setError(undefined);
    try {
      const response = await fetch(
        `/api/publishing/publication-attempts/${encodeURIComponent(attemptId)}/browser-authorization`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ challengeId, confirmed: true }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { code?: string; detail?: string };
        setError(publicationFailureLabel(body.code, body.detail));
      }
    } catch {
      setError("发布服务暂不可用，请稍后重试。");
    } finally {
      setPendingCommand(undefined);
      await refresh();
    }
  }, [refresh]);

  if (!tasks.length) {
    return (
      <section className="mt-8 rounded-[1.75rem] border border-[#e2cfd0] bg-white p-6">
        <h2 className="text-lg font-semibold">当前没有发布任务</h2>
        <p className="mt-2 text-sm leading-6 text-[#835c71]">
          在发布草稿里选择店铺发起发布后，任务会出现在这里。
        </p>
        <Link href="/publishing/drafts" className="mt-4 inline-flex rounded-full bg-[#c24b61] px-4 py-2.5 text-xs font-semibold text-white">
          打开发布草稿
        </Link>
      </section>
    );
  }

  return (
    <div className="mt-8">
      {error ? (
        <p role="alert" className="mb-5 border-l-4 border-[#e47a55] bg-white px-4 py-3 text-sm text-[#7b283a]">
          {error}
        </p>
      ) : null}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="space-y-6">
          {groupOrder.map((group) => {
            const grouped = tasks.filter((task) => task.group === group);
            return (
              <section key={group} aria-label={publicationTaskGroupLabels[group]} className="rounded-[1.75rem] border border-[#e2cfd0] bg-[#fff0e7] p-4 sm:p-5">
                <div className="flex items-baseline justify-between border-b border-[#cbaeb5] pb-3">
                  <h2 className="text-base font-semibold">{publicationTaskGroupLabels[group]}</h2>
                  <span className="font-mono text-xs text-[#835c71]">{String(grouped.length).padStart(2, "0")}</span>
                </div>
                {grouped.length ? (
                  <ul className="mt-3 space-y-3">
                    {grouped.map((task) => (
                      <TaskCard
                        key={task.attemptId}
                        task={task}
                        selected={task.attemptId === selected?.attemptId}
                        onSelect={() => setSelectedId(task.attemptId)}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="mt-3 rounded-2xl bg-white/70 p-4 text-sm text-[#835c71]">
                    {group === "running" ? "没有正在执行的发布任务。" : group === "queued" ? "没有排队中的发布任务。" : "没有已暂停的发布任务。"}
                  </p>
                )}
              </section>
            );
          })}
        </div>

        {selected ? (
          <TaskProgressWindow
            task={selected}
            pendingCommand={pendingCommand}
            onCommand={runCommand}
            onAuthorize={confirmAuthorization}
          />
        ) : null}
      </div>
    </div>
  );
}

function TaskCard({
  task,
  selected,
  onSelect,
}: {
  task: PublicationTaskSummary;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className={`w-full rounded-2xl bg-white px-4 py-3 text-left shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c24b61] focus-visible:ring-offset-2 ${
          selected ? "ring-2 ring-[#c24b61]" : "hover:bg-[#fffaf7]"
        }`}
      >
        <span className="block truncate font-medium">{task.productCode || "无货号"}</span>
        <span className="mt-1 block truncate text-xs text-[#835c71]">{task.title ?? "无标题"}</span>
        <span className="mt-2 block truncate text-xs text-[#835c71]">
          {platformLabel(task.platform)} · {task.storeName}
        </span>
        <span className="mt-2 block text-xs text-[#835c71]">
          创建 {formatDate(task.createdAt)} · 最近进展 {formatDate(task.updatedAt)}
        </span>
        <span className="mt-2 inline-block font-mono text-[10px] uppercase tracking-[0.14em] text-[#7b283a]">
          {publicationTaskStatusLabel(task)}
        </span>
      </button>
    </li>
  );
}

function TaskProgressWindow({
  task,
  pendingCommand,
  onCommand,
  onAuthorize,
}: {
  task: PublicationTaskSummary;
  pendingCommand: string | undefined;
  onCommand: (attemptId: string, command: "pause" | "resume" | "cancel") => void;
  onAuthorize: (attemptId: string, challengeId: string) => void;
}) {
  const completed = task.steps.filter((step) => step.status === "completed");
  const terminal = ["published", "failed", "rejected", "cancelled"].includes(task.status);
  const busy = (command: string) => pendingCommand === `${task.attemptId}:${command}`;
  const can = (command: PublicationTaskSummary["actions"][number]) => task.actions.includes(command);
  return (
    <section className="rounded-[1.75rem] border border-[#e2cfd0] bg-white p-5 sm:p-6">
      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#c24b61]">Task progress</p>
      <h2 className="mt-1 text-lg font-semibold">{task.productCode || "无货号"} · {task.title ?? "无标题"}</h2>
      <p className="mt-2 text-sm text-[#835c71]">
        {platformLabel(task.platform)} · {task.storeName} · {publicationTaskStatusLabel(task)}
      </p>

      <div className="mt-5 space-y-1">
        <h3 className="text-sm font-semibold">步骤进度</h3>
        <ol className="mt-2 space-y-1.5">
          {task.steps.map((step) => (
            <li key={step.step} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <span className={step.status === "upcoming" ? "text-[#a9999f]" : "text-[#351b35]"}>
                {step.status === "completed" ? "✓ " : step.status === "current" ? "▶ " : "· "}
                {publicationStepLabel(step.step)}
              </span>
              <span className="text-xs text-[#835c71]">
                {step.completedAt
                  ? `完成于 ${formatDate(step.completedAt)}`
                  : step.status === "current" ? "进行中或等待中" : "尚未开始"}
              </span>
            </li>
          ))}
        </ol>
        <p className="pt-2 text-sm text-[#835c71]">
          已完成 {completed.length} 步 · 当前步骤 {publicationStepLabel(task.currentStep)} · 下一步{" "}
          {task.nextStep ? publicationStepLabel(task.nextStep) : terminal ? "无（任务已结束）" : "无"}
        </p>
        {task.platformReason ? (
          <p className="mt-2 border-l-4 border-[#e47a55] bg-[#fff0e7] px-3 py-2 text-xs leading-5 text-[#7b283a]">
            {publicationAttemptReasonLabel(task.platformReason)}
          </p>
        ) : null}
      </div>

      {task.status === "awaiting_connection" ? (
        <div className="mt-5 rounded-2xl border border-[#cbaeb5] bg-[#fff0e7] p-4">
          <h3 className="text-sm font-semibold">需要重新登录店铺</h3>
          <p className="mt-2 text-xs leading-5 text-[#7b283a]">
            点击后会打开这家店铺的可见浏览器窗口。登录验证成功后，这条任务会自动回到队列并从当前步骤继续，无需再点“继续任务”。
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <form action={`/api/publishing/stores/${encodeURIComponent(task.storeId)}/connect`} method="post">
              <button
                type="submit"
                className="rounded-full bg-[#c24b61] px-4 py-2 text-xs font-semibold text-white"
              >
                重新登录并自动继续
              </button>
            </form>
            <Link
              href="/stores"
              className="text-xs font-semibold text-[#7b283a] underline underline-offset-4"
            >
              打开店铺管理
            </Link>
          </div>
        </div>
      ) : null}

      <div className="mt-5">
        <h3 className="text-sm font-semibold">最近事件</h3>
        <ul className="mt-2 divide-y divide-[#e2cfd0]">
          {task.events.length ? [...task.events].reverse().slice(0, 10).map((event, index) => (
            <li key={`${event.action}-${event.occurredAt}-${index}`} className="grid gap-1 py-2 text-xs sm:grid-cols-[1fr_auto] sm:items-baseline">
              <span className="text-[#351b35]">
                {publicationTaskEventLabel(event.action)}
                {event.step ? ` · ${publicationStepLabel(event.step)}` : ""}
              </span>
              <time className="text-[#835c71]">{formatDate(event.occurredAt)}</time>
              {event.reason ? (
                <span className="text-[#7b283a] sm:col-span-2">
                  {publicationAttemptReasonLabel(event.reason)}
                </span>
              ) : null}
            </li>
          )) : <li className="py-2 text-xs text-[#835c71]">还没有任务事件。</li>}
        </ul>
      </div>

      <div className="mt-5 space-y-1 text-xs text-[#835c71]">
        <h3 className="text-sm font-semibold text-[#351b35]">内部标识</h3>
        <CopyableId label="任务 ID" value={task.attemptId} />
        <CopyableId label="草稿 ID" value={task.draftId} />
        <CopyableId label="店铺 ID" value={task.storeId} />
        <p className="pt-1">
          <Link
            href={`/publishing/drafts/${encodeURIComponent(task.draftId)}`}
            className="font-semibold text-[#c24b61] underline underline-offset-4"
          >
            打开发布草稿
          </Link>
        </p>
      </div>

      {task.authorizationChallenge ? (
        <div className="mt-5 rounded-2xl border border-[#cbaeb5] bg-[#fff0e7] p-4">
          <h3 className="text-sm font-semibold">这次发布需要你先确认上传授权</h3>
          {task.authorizationChallenge.message ? (
            <p className="mt-2 text-xs leading-5 text-[#7b283a]">{task.authorizationChallenge.message}</p>
          ) : null}
          {task.authorizationChallenge.hasScreenshot ? (
            <a
              href={`/api/publishing/publication-attempts/${encodeURIComponent(task.attemptId)}/browser-authorization-screenshot`}
              target="_blank"
              className="mt-2 inline-block text-xs font-semibold text-[#c24b61] underline underline-offset-4"
            >
              查看受保护截图
            </a>
          ) : null}
          <p className="mt-2 text-xs leading-5 text-[#835c71]">
            暂停不会替你确认授权，也不会自动恢复店铺登录态。确认后会从当前步骤继续。
          </p>
          <button
            type="button"
            disabled={busy("authorize")}
            onClick={() => onAuthorize(task.attemptId, task.authorizationChallenge!.challengeId)}
            className="mt-3 rounded-full bg-[#c24b61] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
          >
            {busy("authorize") ? "正在确认…" : "我已确认，使用同一授权继续"}
          </button>
        </div>
      ) : null}

      {!terminal && task.actions.length ? (
        <div className="mt-5 flex flex-wrap gap-2 border-t border-[#e2cfd0] pt-4">
          {can("resume") ? (
            <button
              type="button"
              disabled={busy("resume")}
              onClick={() => onCommand(task.attemptId, "resume")}
              className="rounded-full bg-[#c24b61] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
            >
              {busy("resume") ? "正在继续…" : "继续任务"}
            </button>
          ) : null}
          {can("pause") ? (
            <button
              type="button"
              disabled={busy("pause")}
              onClick={() => onCommand(task.attemptId, "pause")}
              className="rounded-full border border-[#cbaeb5] px-4 py-2 text-xs font-semibold text-[#351b35] disabled:opacity-60"
            >
              {busy("pause") ? "正在暂停…" : "暂停任务"}
            </button>
          ) : null}
          {can("cancel") ? (
          <button
            type="button"
            disabled={busy("cancel")}
            onClick={() => {
              const confirmed = window.confirm(
                "结束这条发布任务？当前浏览器步骤会先安全收尾，任务保留在审计记录中；" +
                "已经提交到平台的商品不会被撤销。",
              );
              if (confirmed) onCommand(task.attemptId, "cancel");
            }}
            className="rounded-full border border-[#7b283a] px-4 py-2 text-xs font-semibold text-[#7b283a] disabled:opacity-60"
          >
            {busy("cancel") ? "正在结束…" : "结束任务"}
          </button>
          ) : (
            <p className="text-xs leading-5 text-[#835c71]">
              这次发布已经有平台结果，不能用“结束任务”改变它；请到发布历史同步状态。
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
}

function CopyableId({ label, value }: { label: string; value: string }) {
  return (
    <p className="flex items-baseline gap-2">
      <span className="shrink-0">{label}</span>
      <input
        readOnly
        value={value}
        aria-label={label}
        onFocus={(event) => event.currentTarget.select()}
        className="min-w-0 flex-1 rounded-lg border border-[#e2cfd0] bg-[#fffaf7] px-2 py-1 font-mono text-[11px] text-[#351b35]"
      />
    </p>
  );
}
