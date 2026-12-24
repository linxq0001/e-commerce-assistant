"use client";

import { StatusBadge } from "@/components/ui/badge";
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
  const binding = store.browserBindings?.ziniao;
  const submissionMode = store.submissionMode === "automatic" ? "automatic" : "manual";
  const defaults = store.defaults ?? {};
  const activeRecovery = hasActiveStoreRecovery(store) ? store.connectionRecovery : undefined;
  const recoveryLabel = storeRecoveryBannerLabel(store.connectionRecovery);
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

      <form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/proxy?returnTo=/stores`} method="post" className="mt-4 flex gap-2">
        <input
          name="proxyUrl"
          type="url"
          required={activeProvider === "cloak"}
          defaultValue={store.proxyUrl ?? ""}
          aria-label={`${store.name} 固定美国住宅代理`}
          placeholder={activeProvider === "cloak" ? "代理地址（必填）" : "Cloak 代理地址（可选）"}
          className="min-w-0 h-9 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)]"
        />
        <button className="inline-flex min-h-9 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]">
          保存代理
        </button>
      </form>

      <form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/browser-binding?returnTo=/stores`} method="post" className="mt-3 space-y-1.5">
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
            disabled={!ziniaoAvailable}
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
        <form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/defaults?returnTo=/stores`} method="post" className="mt-2 grid gap-2 sm:grid-cols-2">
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
            disabled={!publishingAvailable}
            className="inline-flex min-h-8 w-fit items-center justify-center rounded-md bg-[var(--accent-brand)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-brand-hover)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            保存默认值
          </button>
        </form>
      </details>

      <details className="mt-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-[var(--text-primary)]">浏览器提交模式：{submissionMode === "automatic" ? "自动提交" : "人工提交"}</summary>
        <form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/submission-mode`} method="post" className="mt-2 space-y-2 text-xs text-[var(--text-secondary)]">
          <p className="leading-5">切到自动提交前，须先在本店完成一次「人工提交 → 审核列表 → 状态同步为已发布」的完整闭环。</p>
          <input type="hidden" name="mode" value={submissionMode === "automatic" ? "manual" : "automatic"} />
          {submissionMode === "manual" ? (
            <label className="flex items-center gap-2 text-[var(--text-primary)]">
              <input type="checkbox" name="confirmed" required />
              确认由系统在发布确认后自动完成最终提交
            </label>
          ) : null}
          <button
            disabled={!publishingAvailable}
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
          </summary>
          <p className="mt-2 text-xs text-[var(--text-secondary)]">启用后立即处理新投放，等待平台结果时每15分钟复查，按锁定报价自动接受或拒绝新品议价，复色后自动改价并写入库存。已授权 API 的店铺自动上架，浏览器流程由运营点击上架。</p>
          <form method="post" action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/first-listing`} className="mt-2 flex gap-2 text-xs">
            <button type="submit" name="action" value={store.firstListingEnabled ? "disable" : "enable"}
              className="rounded-md border border-[var(--border-strong)] px-3 py-1.5" disabled={!publishingAvailable}>
              {store.firstListingEnabled ? "暂停流程" : "启用流程"}
            </button>
            {store.firstListingEnabled ? <button type="submit" name="action" value="scan"
              className="rounded-md border border-[var(--border-strong)] px-3 py-1.5" disabled={!publishingAvailable}>立即扫描</button> : null}
          </form>
        </details>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/connect?returnTo=/stores`} method="post">
          <button
            disabled={connectDisabled}
            className="inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--accent-brand)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--accent-brand)] hover:bg-[var(--accent-brand-soft)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {connectButtonLabel}
          </button>
        </form>
        {activeRecovery ? (
          <form action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/cancel-recovery?returnTo=/stores`} method="post">
            <button
              className="inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              取消等待
            </button>
          </form>
        ) : null}
        <form
          action={`/api/publishing/stores/${encodeURIComponent(store.storeId)}/delete?returnTo=/stores`}
          method="post"
          onSubmit={(event) => {
            if (typeof window !== "undefined") {
              const confirmed = window.confirm(
                `确认删除店铺「${store.name}（${store.platformStoreId}）」？该店铺关联的未提交投放草稿、规则缓存和本地浏览器 Profile 将一并清理。`,
              );
              if (!confirmed) event.preventDefault();
            }
          }}
        >
          <button
            disabled={!publishingAvailable}
            className="inline-flex min-h-8 items-center justify-center rounded-md border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3 text-[13px] font-medium text-[var(--status-danger-text)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            删除店铺
          </button>
        </form>
      </div>
    </article>
  );
}
