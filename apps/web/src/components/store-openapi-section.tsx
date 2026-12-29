"use client";

import { useState } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { parseSheinCallbackInput } from "@/lib/shein-callback-parser";
import type { ManagedStore } from "@/lib/store-service-client";

const REDIRECT_URL_STORAGE_KEY = "shein_openapi_last_redirect_url";

function formatAuthorizedAt(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function readApiError(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object") {
    const rec = payload as Record<string, unknown>;
    if (typeof rec.detail === "string" && rec.detail.trim()) return rec.detail.trim();
    if (typeof rec.message === "string" && rec.message.trim()) return rec.message.trim();
  }
  return fallback;
}

export function StoreOpenApiSection({
  store,
  onUpdated,
}: {
  store: ManagedStore;
  onUpdated: () => Promise<void>;
}) {
  const confirm = useConfirm();
  const openApi = store.openApi ?? null;
  const [panelOpen, setPanelOpen] = useState(false);
  const [redirectUrl, setRedirectUrl] = useState("");
  const [authorizeUrl, setAuthorizeUrl] = useState("");
  const [callbackInput, setCallbackInput] = useState("");
  const [busyAction, setBusyAction] = useState<"url" | "exchange" | "test" | "revoke" | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "danger" | "info"; text: string } | null>(null);

  async function handleGenerateUrl(openWindow: boolean) {
    const targetRedirect = redirectUrl.trim();
    if (!targetRedirect) {
      setNotice({ tone: "danger", text: "请先填写回调地址（redirectUrl）。" });
      return;
    }
    if (typeof window !== "undefined") {
      window.localStorage.setItem(REDIRECT_URL_STORAGE_KEY, targetRedirect);
    }
    setBusyAction("url");
    setNotice(null);
    try {
      const query = new URLSearchParams({ redirectUrl: targetRedirect });
      const response = await fetch(
        `/api/stores/${encodeURIComponent(store.storeId)}/openapi/authorize-url?${query.toString()}`,
        { cache: "no-store" },
      );
      const payload = await response.json().catch(() => ({})) as { authorizeUrl?: string; detail?: string };
      if (!response.ok || !payload.authorizeUrl) {
        setNotice({ tone: "danger", text: readApiError(payload, "生成授权链接失败。") });
        return;
      }
      setAuthorizeUrl(payload.authorizeUrl);
      if (openWindow && typeof window !== "undefined") {
        window.open(payload.authorizeUrl, "_blank", "noopener,noreferrer");
        setNotice({
          tone: "info",
          text: "已在新标签页打开 SHEIN 授权页。请用该店铺的 SHEIN 商家账号确认授权；若回调地址尚未指向本系统，请复制跳转后的完整地址栏或 tempToken 粘贴到下方。",
        });
      } else {
        setNotice({ tone: "info", text: "授权链接已生成，可点击复制或在对应店铺浏览器中打开。" });
      }
    } catch {
      setNotice({ tone: "danger", text: "请求失败，请检查网络连接。" });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCopyUrl() {
    if (!authorizeUrl || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(authorizeUrl);
      setNotice({ tone: "success", text: "授权链接已复制到剪贴板。" });
    } catch {
      setNotice({ tone: "danger", text: "复制失败，请手动选中下方链接复制。" });
    }
  }

  async function handleExchangeToken() {
    const parsed = parseSheinCallbackInput(callbackInput);
    if (!parsed?.tempToken) {
      setNotice({ tone: "danger", text: "请粘贴回调后的完整 URL 或 tempToken。" });
      return;
    }
    if (parsed.storeId && parsed.storeId !== store.storeId) {
      setNotice({
        tone: "danger",
        text: "该回调链接里的 state 属于另一家店铺，请确认没有粘贴错店铺。",
      });
      return;
    }
    setBusyAction("exchange");
    setNotice(null);
    try {
      const response = await fetch(
        `/api/stores/${encodeURIComponent(store.storeId)}/openapi/exchange-token`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ rawInput: callbackInput.trim() }),
        },
      );
      const payload = await response.json().catch(() => ({})) as { openKeyId?: string; environment?: string; detail?: string };
      if (!response.ok) {
        setNotice({ tone: "danger", text: readApiError(payload, "换取 OpenAPI 凭证失败。") });
        return;
      }
      setCallbackInput("");
      setAuthorizeUrl("");
      setPanelOpen(false);
      await onUpdated();
      setNotice({
        tone: "success",
        text: `OpenAPI 授权成功（openKeyId: ${payload.openKeyId ?? "已保存"}）。`,
      });
    } catch {
      setNotice({ tone: "danger", text: "提交失败，请检查服务是否在线。" });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleTestConnection() {
    setBusyAction("test");
    setNotice(null);
    try {
      const response = await fetch(
        `/api/stores/${encodeURIComponent(store.storeId)}/openapi/store-info`,
        { method: "POST" },
      );
      const payload = await response.json().catch(() => ({})) as {
        openKeyId?: string;
        environment?: string;
        info?: Record<string, unknown>;
        detail?: string;
      };
      if (!response.ok) {
        setNotice({ tone: "danger", text: readApiError(payload, "OpenAPI 连通性校验失败。") });
        return;
      }
      const supplierId = payload.info && typeof payload.info.supplierId !== "undefined"
        ? ` · supplierId=${String(payload.info.supplierId)}`
        : "";
      setNotice({
        tone: "success",
        text: `OpenAPI 连通正常 [${payload.environment ?? openApi?.environment ?? "prod"}]${supplierId}`,
      });
    } catch {
      setNotice({ tone: "danger", text: "连通测试请求失败，请检查服务状态。" });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRevoke() {
    const confirmed = await confirm({
      title: `确认解除「${store.name}（${store.platformStoreId}）」的 SHEIN OpenAPI 授权？`,
      description: "解除后该店铺将自动回退到浏览器通道。",
      confirmLabel: "确认解除",
      variant: "destructive",
    });
    if (!confirmed) return;
    setBusyAction("revoke");
    setNotice(null);
    try {
      const response = await fetch(
        `/api/stores/${encodeURIComponent(store.storeId)}/openapi/credentials`,
        { method: "DELETE" },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setNotice({ tone: "danger", text: readApiError(payload, "解除授权失败。") });
        return;
      }
      await onUpdated();
      setNotice({ tone: "info", text: "已解除该店铺的 SHEIN OpenAPI 授权，已回退为浏览器通道。" });
    } catch {
      setNotice({ tone: "danger", text: "解除授权请求失败。" });
    } finally {
      setBusyAction(null);
    }
  }

  const noticeClass = notice?.tone === "success"
    ? "border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success-text)]"
    : notice?.tone === "danger"
      ? "border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]"
      : "border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info-text)]";

  return (
    <div className="mt-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-[var(--text-primary)]">SHEIN OpenAPI</span>
          <StatusBadge tone={openApi ? "success" : "warning"} className="text-[11px]">
            {openApi ? `已授权 · ${openApi.environment}` : "未授权"}
          </StatusBadge>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setPanelOpen((prev) => {
                const next = !prev;
                if (next && !redirectUrl && typeof window !== "undefined") {
                  const saved = window.localStorage.getItem(REDIRECT_URL_STORAGE_KEY)?.trim();
                  setRedirectUrl(saved || `${window.location.origin}/stores/openapi/callback`);
                }
                return next;
              });
              setNotice(null);
            }}
            disabled={busyAction !== null}
            className="inline-flex min-h-7 items-center justify-center rounded-md border border-[var(--accent-brand)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--accent-brand)] hover:bg-[var(--accent-brand-soft)] disabled:opacity-45"
          >
            {panelOpen ? "收起授权" : openApi ? "重新授权" : "授权 OpenAPI"}
          </button>
          {openApi ? (
            <>
              <button
                type="button"
                onClick={() => void handleTestConnection()}
                disabled={busyAction !== null}
                className="inline-flex min-h-7 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-45"
              >
                {busyAction === "test" ? "测试中…" : "测试连通"}
              </button>
              <button
                type="button"
                onClick={() => void handleRevoke()}
                disabled={busyAction !== null}
                className="inline-flex min-h-7 items-center justify-center rounded-md border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2.5 text-xs font-medium text-[var(--status-danger-text)] disabled:opacity-45"
              >
                {busyAction === "revoke" ? "解除中…" : "解除"}
              </button>
            </>
          ) : null}
        </div>
      </div>

      {openApi ? (
        <p className="mt-1.5 font-mono text-[11px] text-[var(--text-muted)]">
          openKeyId: {openApi.openKeyId} · 授权于 {formatAuthorizedAt(openApi.authorizedAt)}
        </p>
      ) : (
        <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
          授权后订单、售后、类目、规则、商品维护与自动发品将自动切换为官方 OpenAPI。
        </p>
      )}

      {notice ? (
        <p className={`mt-2 rounded-md border px-2.5 py-1.5 text-xs leading-5 ${noticeClass}`}>
          {notice.text}
        </p>
      ) : null}

      {panelOpen ? (
        <div className="mt-3 space-y-3 border-t border-[var(--border-default)] pt-3">
          <div className="space-y-1.5">
            <label
              htmlFor={`openapi-redirect-${store.storeId}`}
              className="block text-xs font-medium text-[var(--text-primary)]"
            >
              1. 回调地址（redirectUrl）
            </label>
            <input
              id={`openapi-redirect-${store.storeId}`}
              type="url"
              value={redirectUrl}
              onChange={(event) => setRedirectUrl(event.target.value)}
              placeholder="https://你的回调域名/stores/openapi/callback"
              className="h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)]"
            />
            <p className="text-[11px] leading-4 text-[var(--text-muted)]">
              若线上回调地址仍在审批中，可先填当前可用的回调/穿透地址；授权后浏览器跳转到的 URL 里会带 tempToken，复制到下方即可完成授权。
            </p>
            <div className="flex flex-wrap gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => void handleGenerateUrl(true)}
                disabled={busyAction !== null}
                className="inline-flex min-h-8 items-center justify-center rounded-md bg-[var(--accent-brand)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-brand-hover)] disabled:opacity-45"
              >
                {busyAction === "url" ? "生成中…" : "生成并打开授权页"}
              </button>
              <button
                type="button"
                onClick={() => void handleGenerateUrl(false)}
                disabled={busyAction !== null}
                className="inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-45"
              >
                仅生成链接
              </button>
            </div>
          </div>

          {authorizeUrl ? (
            <div className="space-y-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">授权链接</span>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="text-[11px] font-medium text-[var(--accent-brand)] hover:underline"
                >
                  复制链接
                </button>
              </div>
              <p className="break-all font-mono text-[11px] text-[var(--text-muted)]">{authorizeUrl}</p>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <label
              htmlFor={`openapi-token-${store.storeId}`}
              className="block text-xs font-medium text-[var(--text-primary)]"
            >
              2. 粘贴回调链接或 tempToken 完成授权
            </label>
            <div className="flex gap-2">
              <input
                id={`openapi-token-${store.storeId}`}
                type="text"
                value={callbackInput}
                onChange={(event) => setCallbackInput(event.target.value)}
                placeholder="粘贴跳转后的完整 URL，或 tempToken=..."
                className="min-w-0 h-8 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)]"
              />
              <button
                type="button"
                onClick={() => void handleExchangeToken()}
                disabled={busyAction !== null || !callbackInput.trim()}
                className="inline-flex min-h-8 shrink-0 items-center justify-center rounded-md bg-[var(--accent-brand)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-brand-hover)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {busyAction === "exchange" ? "换取中…" : "完成授权"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
