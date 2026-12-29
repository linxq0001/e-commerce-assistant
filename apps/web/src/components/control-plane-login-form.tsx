"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";

export function ControlPlaneLoginForm({ nextPath }: { nextPath: string }) {
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) {
      setError("请输入控制面访问令牌。");
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      const response = await fetch("/api/control-plane/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: trimmed, next: nextPath }),
      });
      const payload = (await response.json().catch(() => null)) as {
        detail?: string;
        redirectTo?: string;
      } | null;

      if (!response.ok) {
        setError(payload?.detail ?? "验证失败，请检查访问令牌。");
        return;
      }

      window.location.assign(payload?.redirectTo || "/");
    } catch {
      setError("无法连接验证接口，请稍后重试。");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <label
          htmlFor="control-plane-token"
          className="block text-sm font-medium text-[var(--text-primary)]"
        >
          访问令牌（CONTROL_PLANE_ACCESS_TOKEN）
        </label>
        <div className="relative">
          <input
            id="control-plane-token"
            name="token"
            type={showToken ? "text" : "password"}
            autoComplete="current-password"
            autoFocus
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="粘贴 .env 中的控制面访问令牌"
            className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 pr-16 font-mono text-sm text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-subtle)]"
          />
          <button
            type="button"
            onClick={() => setShowToken((prev) => !prev)}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            {showToken ? "隐藏" : "显示"}
          </button>
        </div>
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3 py-2 text-xs font-medium text-[var(--status-danger-text)]"
        >
          {error}
        </p>
      ) : null}

      <Button type="submit" disabled={submitting} className="h-10 w-full">
        {submitting ? "正在验证…" : "验证并进入工作台"}
      </Button>
    </form>
  );
}
