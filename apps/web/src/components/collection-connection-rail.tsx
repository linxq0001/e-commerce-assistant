"use client";

import { useEffect, useRef, useState } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { CollectionConnection } from "@/lib/collection-service-client";

const platformLabels = {
  "1688": "1688",
  shein: "SHEIN",
  aliexpress: "AliExpress",
} as const;

const statusLabels: Record<string, string> = {
  connected: "已连接",
  needs_login: "需要登录",
  not_connected: "未连接",
};

const POLL_INTERVAL_MS = 3_000;
const MAX_POLL_TICKS = 40;

interface CollectionConnectionRailProps {
  initialConnections: CollectionConnection[];
}

export function CollectionConnectionRail({
  initialConnections,
}: CollectionConnectionRailProps) {
  const [connections, setConnections] = useState<CollectionConnection[]>(initialConnections);
  const [pendingPlatform, setPendingPlatform] = useState<CollectionConnection["platform"] | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "info" | "error"; message: string } | null>(null);
  const [polling, setPolling] = useState(false);
  const pollTicksRef = useRef(0);

  useEffect(() => {
    if (!polling) return;
    pollTicksRef.current = 0;
    const timer = window.setInterval(async () => {
      pollTicksRef.current += 1;
      try {
        const res = await fetch("/api/collection/connections", {
          cache: "no-store",
          headers: { accept: "application/json" },
        });
        if (res.ok) {
          const body = (await res.json()) as { items?: CollectionConnection[] };
          if (Array.isArray(body.items)) {
            setConnections(body.items);
          }
        }
      } catch {
        // Ignore transient polling failures and continue until MAX_POLL_TICKS.
      }
      if (pollTicksRef.current >= MAX_POLL_TICKS) {
        setPolling(false);
      }
    }, POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [polling]);

  async function handleConnect(platform: CollectionConnection["platform"]) {
    const label = platformLabels[platform];
    setPendingPlatform(platform);
    setFeedback(null);
    try {
      const res = await fetch(`/api/collection/connections/${encodeURIComponent(platform)}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ forceVisible: true }),
      });
      const body = (await res.json().catch(() => ({}))) as { detail?: string };
      if (!res.ok) {
        setFeedback({
          tone: "error",
          message: body.detail ?? "发起连接验证失败，请稍后重试。",
        });
        return;
      }
      setFeedback({
        tone: "info",
        message: `已派发「${label}」浏览器验证任务，请在本地弹出的浏览器窗口中完成检查或登录。`,
      });
      setPolling(true);
    } catch {
      setFeedback({
        tone: "error",
        message: "发起连接验证失败，请稍后重试。",
      });
    } finally {
      setPendingPlatform(null);
    }
  }

  return (
    <div className="space-y-2.5">
      {connections.map((connection) => {
        const badgeTone =
          connection.status === "connected"
            ? "success"
            : connection.status === "needs_login"
              ? "warning"
              : "neutral";
        const isPending = pendingPlatform === connection.platform;
        const actionLabel = connection.status === "connected"
          ? isPending
            ? "验证中…"
            : "验证"
          : isPending
            ? "连接中…"
            : "连接";
        return (
          <div
            key={connection.platform}
            className="flex items-center gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-2.5"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] font-mono text-xs font-semibold text-[var(--text-primary)]">
              {connection.platform === "aliexpress" ? "AE" : connection.platform.slice(0, 2).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="block text-[13px] font-semibold text-[var(--text-primary)]">
                {platformLabels[connection.platform]}
              </span>
              <StatusBadge tone={badgeTone}>
                {statusLabels[connection.status] ?? connection.status}
              </StatusBadge>
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isPending}
              onClick={() => void handleConnect(connection.platform)}
            >
              {actionLabel}
            </Button>
          </div>
        );
      })}
      {feedback ? (
        <p
          role={feedback.tone === "error" ? "alert" : "status"}
          className={`rounded-md border px-2.5 py-2 text-xs leading-5 ${
            feedback.tone === "error"
              ? "border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]"
              : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
          }`}
        >
          {feedback.message}
        </p>
      ) : null}
    </div>
  );
}
