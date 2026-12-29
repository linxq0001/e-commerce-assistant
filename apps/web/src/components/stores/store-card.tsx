"use client";

import { useState, type FormEvent } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import type { ManagedStore, ZiniaoStoreOption } from "@/lib/store-service-client";
import {
  platformLabel,
  statusLabel,
  storeConnectionStatusTone,
  storeRecoveryBannerLabel,
} from "@/components/publishing-ui-labels";
import { StoreOpenApiSection } from "@/components/store-openapi-section";

export function hasActiveStoreRecovery(store: Pick<ManagedStore, "connectionRecovery">): boolean {
  return Boolean(store.connectionRecovery && !store.connectionRecovery.endedAt);
}

export function StoreCard({
  store,
  ziniaoStores,
  ziniaoAvailable,
  ziniaoLoading,
  ziniaoDiagnostic,
  boundZiniaoOwners,
  activeProvider,
  publishingAvailable,
  onRefresh,
}: {
  store: ManagedStore;
  ziniaoStores: ZiniaoStoreOption[];
  ziniaoAvailable: boolean;
  ziniaoLoading: boolean;
  ziniaoDiagnostic?: string | undefined;
  boundZiniaoOwners: Map<string, { storeId: string; storeName: string }>;
  activeProvider: "cloak" | "ziniao";
  publishingAvailable: boolean;
  onRefresh: () => Promise<void>;
}) {
  const confirm = useConfirm();
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    tone: "error" | "success";
    text: string;
  } | null>(null);
  const binding = store.browserBindings?.ziniao;
  const submissionMode = store.submissionMode === "automatic" ? "automatic" : "manual";
  const defaults = store.defaults ?? {};
  const activeRecovery = hasActiveStoreRecovery(store) ? store.connectionRecovery : undefined;
  const recoveryLabel = storeRecoveryBannerLabel(store.connectionRecovery);
  const encodedStoreId = encodeURIComponent(store.storeId);

  async function runStoreRequest(
    actionKey: string,
    url: string,
    init: RequestInit,
    successText: string,
    failureText: string,
  ) {
    if (busyAction) return;
    setBusyAction(actionKey);
    setActionFeedback(null);
    try {
      const response = await fetch(url, init);
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          detail?: unknown;
          title?: unknown;
        } | null;
        setActionFeedback({
          tone: "error",
          text:
            typeof body?.detail === "string" && body.detail.trim()
              ? body.detail
              : typeof body?.title === "string" && body.title.trim()
                ? body.title
                : failureText,
        });
        return;
      }
      setActionFeedback({ tone: "success", text: successText });
      await onRefresh();
    } catch {
      setActionFeedback({ tone: "error", text: `${failureText}，请检查网络连接后重试。` });
    } finally {
      setBusyAction(null);
    }
  }

  function handleSaveProxy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void runStoreRequest(
      "proxy",
      `/api/stores/${encodedStoreId}/proxy`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ proxyUrl: String(form.get("proxyUrl") ?? "") }),
      },
      "代理已保存。",
      "保存代理失败",
    );
  }

  function handleSaveBrowserBinding(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void runStoreRequest(
      "binding",
      `/api/stores/${encodedStoreId}/browser-bindings/ziniao`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ externalStoreId: String(form.get("externalStoreId") ?? "") }),
      },
      "紫鸟店铺绑定已保存。",
      "保存紫鸟绑定失败",
    );
  }

  function handleSaveDefaults(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void runStoreRequest(
      "defaults",
      `/api/publishing/target-stores/${encodedStoreId}/defaults`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          warehouse: String(form.get("warehouse") ?? ""),
          currency: String(form.get("currency") ?? ""),
          shipFrom: String(form.get("shipFrom") ?? ""),
          logisticsTemplate: String(form.get("logisticsTemplate") ?? ""),
          serviceTemplate: String(form.get("serviceTemplate") ?? ""),
        }),
      },
      "发布默认值已保存。",
      "保存发布默认值失败",
    );
  }

  function handleSubmissionMode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const nextMode = submissionMode === "automatic" ? "manual" : "automatic";
    void runStoreRequest(
      "submission-mode",
      `/api/publishing/target-stores/${encodedStoreId}/submission-mode`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: nextMode,
          ...(nextMode === "automatic" ? { confirmed: Boolean(form.get("confirmed")) } : {}),
        }),
      },
      nextMode === "automatic" ? "已切换为自动提交。" : "已切回人工提交。",
      "切换提交模式失败",
    );
  }
  const badgeTone = storeConnectionStatusTone(store.connectionStatus, store.connectionRecovery);
  const badgeText = activeRecovery
    ? statusLabel(activeRecovery.status)
    : statusLabel(store.connectionStatus);

  const recoveryBoxClass = activeRecovery?.status === "waiting_login"
    ? "border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info-text)]"
    : activeRecovery && (activeRecovery.status === "identity_mismatch" || activeRecovery.status === "proxy_unavailable")
      ? "border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]"
      : "border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-text)]";

  const missingCloakProxy = activeProvider === "cloak" && !store.proxyUrl;
  const missingZiniaoBinding = activeProvider === "ziniao" && !binding;
  const connectDisabled = !publishingAvailable || missingCloakProxy || missingZiniaoBinding;
  const connectButtonLabel = missingCloakProxy
    ? "先保存代理"
    : missingZiniaoBinding
      ? "先绑定紫鸟店铺"
      : activeRecovery
        ? "重新打开登录窗口"
        : store.connectionStatus === "connected"
          ? "重新验证"
          : "连接 / 登录";

  const bindingMissingFromList = Boolean(
    binding && !ziniaoStores.some((option) => option.externalStoreId === binding.externalStoreId),
  );

  return (
    <article className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-semibold text-[var(--text-primary)]">{store.name}</p>
          <p className="mt-1 text-xs text-[var(--text-muted)]">{platformLabel(store.platform)} · {store.platformStoreId}</p>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            发布通道 · {store.openApiReady ? "SHEIN OpenAPI" : activeProvider === "ziniao" ? `紫鸟${binding ? ` · ${binding.externalStoreName}` : " · 未绑定"}` : "CloakBrowser"} · {store.openApiReady || submissionMode === "automatic" ? "自动提交" : "人工提交"}
          </p>
        </div>
        <StatusBadge tone={badgeTone} className="shrink-0 text-xs">
          {store.openApiReady ? "浏览器 · " : ""}{badgeText}
        </StatusBadge>
      </div>

      {recoveryLabel ? (
        <p className={`mt-3 rounded-lg border px-3 py-2 text-xs leading-5 ${recoveryBoxClass}`}>
          {recoveryLabel}
        </p>
      ) : null}

      {store.platform === "shein-us-marketplace" ? (
        <StoreOpenApiSection store={store} onUpdated={onRefresh} />
      ) : null}

      {actionFeedback ? (
        <p
          role={actionFeedback.tone === "error" ? "alert" : "status"}
          className={`mt-3 rounded-lg border px-3 py-2 text-xs leading-5 ${
            actionFeedback.tone === "error"
              ? "border-[var(--status-danger-border,#fecaca)] bg-[var(--status-danger-bg,#fef2f2)] text-[var(--status-danger-text,#b91c1c)]"
              : "border-[var(--status-success-border,#bbf7d0)] bg-[var(--status-success-bg,#f0fdf4)] text-[var(--status-success-text,#15803d)]"
          }`}
        >
          {actionFeedback.text}
        </p>
      ) : null}

      <form onSubmit={handleSaveProxy} className="mt-4 flex gap-2">
        <input
          name="proxyUrl"
          type="url"
          required={activeProvider === "cloak"}
          defaultValue={store.proxyUrl ?? ""}
          aria-label={`${store.name} 固定美国住宅代理`}
          placeholder={activeProvider === "cloak" ? "代理地址（必填）" : "Cloak 代理地址（可选）"}
          className="min-w-0 h-9 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)]"
        />
        <button
          type="submit"
          disabled={busyAction === "proxy"}
          className="inline-flex min-h-9 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-45"
        >
          保存代理
        </button>
      </form>

      <form onSubmit={handleSaveBrowserBinding} className="mt-3 space-y-1.5">
        <div className="flex gap-2">
          <select
            name="externalStoreId"
            required
            disabled={!ziniaoAvailable}
            defaultValue={binding?.externalStoreId ?? ""}
            aria-label={`${store.name} 紫鸟店铺绑定`}
            className="min-w-0 h-9 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-sm text-[var(--text-primary)] disabled:opacity-60"
          >
            <option value="">选择紫鸟 SHEIN 店铺</option>
            {bindingMissingFromList && binding ? (
              <option value={binding.externalStoreId}>
                {binding.externalStoreName}（已绑定）
              </option>
            ) : null}
            {ziniaoStores.map((option) => {
              const owner = boundZiniaoOwners.get(option.externalStoreId);
              const takenByOther = Boolean(owner && owner.storeId !== store.storeId);
              return (
                <option
                  key={option.externalStoreId}
                  value={option.externalStoreId}
                  disabled={takenByOther}
                >
                  {takenByOther ? `${option.name}（已绑定到 ${owner!.storeName}）` : option.name}
                </option>
              );
            })}
          </select>
          <button
            type="submit"
            disabled={!ziniaoAvailable || busyAction === "binding"}
            className="inline-flex min-h-9 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {binding ? "换绑" : "绑定"}
          </button>
        </div>
        {!ziniaoAvailable ? (
          <p className="text-[11px] text-[var(--text-muted)]">
            {ziniaoLoading ? "正在加载紫鸟店铺…" : ziniaoDiagnostic ? `紫鸟暂不可选：${ziniaoDiagnostic}` : "紫鸟客户端未就绪，启动紫鸟 / ZClaw 后刷新页面即可绑定。"}
          </p>
        ) : null}
      </form>

      <details className="mt-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-[var(--text-primary)]">发布默认值（仓库 / 币种）</summary>
        <form onSubmit={handleSaveDefaults} className="mt-2 grid gap-2 sm:grid-cols-2">
          {[
            ["warehouse", "仓库（必填）"],
            ["currency", "币种（必填，如 USD）"],
            ["shipFrom", "发货地（可选）"],
            ["logisticsTemplate", "物流模板（可选）"],
            ["serviceTemplate", "服务模板（可选）"],
          ].map(([name, label]) => (
            <input
              key={name}
              name={name}
              defaultValue={defaults[name!] ?? ""}
              aria-label={`${store.name} ${label}`}
              placeholder={label}
              className="h-8 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)]"
            />
          ))}
          <button
            type="submit"
            disabled={!publishingAvailable || busyAction === "defaults"}
            className="inline-flex min-h-8 w-fit items-center justify-center rounded-md bg-[var(--accent-brand)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-brand-hover)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            保存默认值
          </button>
        </form>
      </details>

      <details className="mt-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-[var(--text-primary)]">浏览器提交模式：{submissionMode === "automatic" ? "自动提交" : "人工提交"}</summary>
        <form onSubmit={handleSubmissionMode} className="mt-2 space-y-2 text-xs text-[var(--text-secondary)]">
          <p className="leading-5">切到自动提交前，须先在本店完成一次「人工提交 → 审核列表 → 状态同步为已发布」的完整闭环。</p>
          <input type="hidden" name="mode" value={submissionMode === "automatic" ? "manual" : "automatic"} />
          {submissionMode === "manual" ? (
            <label className="flex items-center gap-2 text-[var(--text-primary)]">
              <input type="checkbox" name="confirmed" required />
              确认由系统在发布确认后自动完成最终提交
            </label>
          ) : null}
          <button
            type="submit"
            disabled={!publishingAvailable || busyAction === "submission-mode"}
            className="inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {submissionMode === "automatic" ? "切回人工提交" : "切换为自动提交"}
          </button>
        </form>
      </details>

      {store.platform === "shein-us-marketplace" ? (
        <details className="mt-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-[var(--text-primary)]">
            女鞋首次上架流程 · {store.firstListingEnabled ? "已启用" : "已关闭"}
            {store.firstListingEnabled ? ` · ${store.firstListingImmediate === false ? "默认改价后暂缓上架" : "默认马上上架"}` : ""}
          </summary>
          <p className="mt-2 text-xs text-[var(--text-secondary)]">启用后立即处理新投放，等待平台结果时每15分钟复查，按锁定报价自动接受或拒绝新品议价，复色后自动改价。默认马上上架的店铺会继续写库存并自动上架；暂缓上架的店铺会在改价后停住，不写库存，待运营手动上架。修改默认设置仅影响之后新发布的商品。</p>
          <div className="mt-2 flex flex-wrap gap-2 text-xs">
            <button
              type="button"
              disabled={!publishingAvailable || busyAction === "first-listing"}
              onClick={() =>
                void runStoreRequest(
                  "first-listing",
                  `/api/publishing/stores/${encodedStoreId}/first-listing`,
                  {
                    method: "PUT",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ enabled: !store.firstListingEnabled }),
                  },
                  store.firstListingEnabled ? "已暂停首次上架流程。" : "已启用首次上架流程。",
                  "更新首次上架流程失败",
                )
              }
              className="rounded-md border border-[var(--border-strong)] px-3 py-1.5 disabled:opacity-45"
            >
              {store.firstListingEnabled ? "暂停流程" : "启用流程"}
            </button>
            {store.firstListingEnabled ? (
              <>
                <button
                  type="button"
                  disabled={!publishingAvailable || busyAction === "first-listing-immediate"}
                  onClick={() =>
                    void runStoreRequest(
                      "first-listing-immediate",
                      `/api/publishing/stores/${encodedStoreId}/first-listing`,
                      {
                        method: "PUT",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ immediateListing: store.firstListingImmediate === false }),
                      },
                      store.firstListingImmediate === false
                        ? "已设为默认马上上架（仅影响新发布商品）。"
                        : "已设为默认改价后暂缓上架（仅影响新发布商品）。",
                      "更新默认上架策略失败",
                    )
                  }
                  className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 disabled:opacity-45"
                >
                  {store.firstListingImmediate === false ? "改为默认马上上架" : "改为默认暂缓上架"}
                </button>
                <button
                  type="button"
                  disabled={!publishingAvailable || busyAction === "first-listing-scan"}
                  onClick={() =>
                    void runStoreRequest(
                      "first-listing-scan",
                      `/api/publishing/stores/${encodedStoreId}/first-listing/scan`,
                      { method: "POST" },
                      "已触发立即扫描。",
                      "扫描失败",
                    )
                  }
                  className="rounded-md border border-[var(--border-strong)] px-3 py-1.5 disabled:opacity-45"
                >
                  立即扫描
                </button>
              </>
            ) : null}
          </div>
        </details>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={connectDisabled || busyAction === "connect"}
          onClick={() =>
            void runStoreRequest(
              "connect",
              `/api/publishing/target-stores/${encodedStoreId}/connect`,
              { method: "POST" },
              "已发起店铺连接。",
              "连接店铺失败",
            )
          }
          className="inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--accent-brand)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--accent-brand)] hover:bg-[var(--accent-brand-soft)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {connectButtonLabel}
        </button>
        {activeRecovery ? (
          <button
            type="button"
            disabled={busyAction === "cancel-recovery"}
            onClick={() =>
              void runStoreRequest(
                "cancel-recovery",
                `/api/stores/${encodedStoreId}/connection-recovery`,
                { method: "DELETE" },
                "已取消等待登录。",
                "取消等待失败",
              )
            }
            className="inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-45"
          >
            取消等待
          </button>
        ) : null}
        <Button
          type="button"
          variant="danger"
          size="xs"
          disabled={!publishingAvailable || busyAction === "delete"}
          onClick={async () => {
            const confirmed = await confirm({
              title: `确认删除店铺「${store.name}（${store.platformStoreId}）」？`,
              description: "该店铺关联的未提交投放草稿、规则缓存和本地浏览器 Profile 将一并清理。",
              confirmLabel: "确认删除",
              variant: "destructive",
            });
            if (!confirmed) return;
            await runStoreRequest(
              "delete",
              `/api/publishing/target-stores/${encodedStoreId}`,
              { method: "DELETE" },
              "店铺已删除。",
              "删除店铺失败",
            );
          }}
        >
            删除店铺
          </Button>
      </div>
    </article>
  );
}
