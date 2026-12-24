"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertBanner } from "@/components/ui/alert-banner";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, inputControlClass, selectControlClass } from "@/components/ui/form-field";
import { PageShell } from "@/components/ui/page-shell";
import type { StoreManagementSnapshot } from "@/lib/store-management-data";
import type { BrowserSettings, ManagedStore, ZiniaoStoreOption } from "@/lib/store-service-client";
import {
  platformLabel,
  statusLabel,
  storeConnectionStatusTone,
  storeRecoveryBannerLabel,
} from "./publishing-ui-labels";
import { StoreOpenApiSection } from "./store-openapi-section";

const recoveryPollIntervalMs = 3_000;

export function hasActiveStoreRecovery(store: Pick<ManagedStore, "connectionRecovery">): boolean {
  return Boolean(store.connectionRecovery && !store.connectionRecovery.endedAt);
}

export function shouldPollStoreRecoveries(options: {
  visible: boolean;
  stores: Array<Pick<ManagedStore, "connectionRecovery">>;
}): boolean {
  return options.visible && options.stores.some(hasActiveStoreRecovery);
}

export function StoreManagementWorkspace({
  data,
  publishingAvailable = true,
  browserSettings,
  ziniao = { available: false, stores: [] },
  ziniaoRequest,
  success,
  error,
}: {
  data: { available: boolean; stores: ManagedStore[] };
  publishingAvailable?: boolean;
  browserSettings?: BrowserSettings;
  ziniao?: { available: boolean; stores: ZiniaoStoreOption[]; diagnostic?: string };
  ziniaoRequest?: Promise<StoreManagementSnapshot["ziniao"]>;
  success?: string;
  error?: string;
}) {
  const [polled, setPolled] = useState<{
    baseStores: ManagedStore[];
    stores: ManagedStore[];
    browserSettings?: BrowserSettings;
    ziniao?: { available: boolean; stores: ZiniaoStoreOption[]; diagnostic?: string };
    publishingAvailable?: boolean;
    liveNotice?: string;
  } | undefined>();
  const [resolvedZiniao, setResolvedZiniao] = useState<{
    request: Promise<StoreManagementSnapshot["ziniao"]>;
    value: StoreManagementSnapshot["ziniao"];
  }>();
  useEffect(() => {
    if (!ziniaoRequest) return;
    let active = true;
    void ziniaoRequest.then((value) => {
      if (active) setResolvedZiniao({ request: ziniaoRequest, value });
    });
    return () => { active = false; };
  }, [ziniaoRequest]);

  const activePolled = polled?.baseStores === data.stores ? polled : undefined;
  const stores = activePolled?.stores ?? data.stores;
  const liveBrowserSettings = activePolled?.browserSettings ?? browserSettings;
  const initialZiniao = resolvedZiniao?.request === ziniaoRequest ? resolvedZiniao?.value : undefined;
  const liveZiniao = activePolled?.ziniao ?? initialZiniao ?? ziniao;
  const ziniaoLoading = Boolean(ziniaoRequest && !initialZiniao && !activePolled?.ziniao);
  const livePublishingAvailable = activePolled?.publishingAvailable ?? publishingAvailable;
  const liveNotice = activePolled?.liveNotice;

  const recoveringIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    recoveringIdsRef.current = new Set(
      stores.filter(hasActiveStoreRecovery).map((store) => store.storeId),
    );
  }, [stores]);

  const refreshStores = useCallback(async () => {
    try {
      const response = await fetch("/api/stores", { cache: "no-store" });
      if (!response.ok) return;
      const snapshot = await response.json() as {
        available?: boolean;
        publishingAvailable?: boolean;
        stores?: ManagedStore[];
        browserSettings?: BrowserSettings;
        ziniao?: { available: boolean; stores: ZiniaoStoreOption[]; diagnostic?: string };
      };
      if (!Array.isArray(snapshot.stores)) return;
      const nextStores = snapshot.stores;
      const newlyConnected = nextStores.filter(
        (store) => recoveringIdsRef.current.has(store.storeId) && store.connectionStatus === "connected",
      );
      let notice: string | undefined;
      if (newlyConnected.length > 0) {
        const names = newlyConnected.map((item) => item.name).join("、");
        notice = `已检测到「${names}」完成 SHEIN 登录，店铺连接状态已自动更新。`;
        if (typeof window !== "undefined" && window.location.search) {
          window.history.replaceState(null, "", window.location.pathname);
        }
      }
      setPolled((prev) => ({
        baseStores: data.stores,
        stores: nextStores,
        ...(snapshot.browserSettings
          ? { browserSettings: snapshot.browserSettings }
          : prev?.browserSettings ? { browserSettings: prev.browserSettings } : {}),
        ...(snapshot.ziniao
          ? { ziniao: snapshot.ziniao }
          : prev?.ziniao ? { ziniao: prev.ziniao } : {}),
        ...(typeof snapshot.publishingAvailable === "boolean"
          ? { publishingAvailable: snapshot.publishingAvailable }
          : prev?.publishingAvailable !== undefined ? { publishingAvailable: prev.publishingAvailable } : {}),
        ...(notice ? { liveNotice: notice } : prev?.liveNotice ? { liveNotice: prev.liveNotice } : {}),
      }));
    } catch {
      // 网络抖动时保留当前视图，等待下一轮检查。
    }
  }, [data.stores]);

  useEffect(() => {
    const isVisible = () => typeof document === "undefined" || document.visibilityState === "visible";
    if (!shouldPollStoreRecoveries({ visible: isVisible(), stores })) return;
    const timer = setInterval(() => {
      if (shouldPollStoreRecoveries({ visible: isVisible(), stores })) {
        void refreshStores();
      }
    }, recoveryPollIntervalMs);
    return () => clearInterval(timer);
  }, [refreshStores, stores]);

  const activeProvider = liveBrowserSettings?.activeProvider ?? "cloak";
  const boundZiniaoOwners = useMemo(() => {
    const owners = new Map<string, { storeId: string; storeName: string }>();
    for (const store of stores) {
      const boundId = store.browserBindings?.ziniao?.externalStoreId;
      if (boundId) owners.set(boundId, { storeId: store.storeId, storeName: store.name });
    }
    return owners;
  }, [stores]);

  const effectiveSuccess = liveNotice ?? success;
  const hasBanners = Boolean(effectiveSuccess || error || (data.available && !livePublishingAvailable));
  const banners = (
    <div className="space-y-2">
      {effectiveSuccess ? <AlertBanner tone="success">{effectiveSuccess}</AlertBanner> : null}
      {error ? <AlertBanner tone="danger">{error}</AlertBanner> : null}
      {data.available && !livePublishingAvailable ? (
        <AlertBanner tone="warning" title="发布服务（publishing-service）暂不可用">
          店铺列表已从 store-service 加载，但新建店铺、发起连接、保存发布默认值、切换提交模式与删除店铺需要启动 publishing-service 后才能提交。
        </AlertBanner>
      ) : null}
    </div>
  );

  return (
    <PageShell
      width="narrow"
      eyebrow="发布与店铺"
      title="店铺管理"
      description="每家店独享登录态、浏览器环境与固定出口 IP；在这里创建、绑定、登录验证或移除店铺。"
      actions={
        <Link href="/settings" prefetch={false} className={buttonVariants({ variant: "outline" })}>
          浏览器提供方设置
        </Link>
      }
      banner={hasBanners ? banners : undefined}
    >
      <div className="space-y-4">
        {!data.available ? (
          <Card>
            <CardHeader>
              <div>
                <CardTitle>店铺服务暂不可用</CardTitle>
                <CardDescription>启动 store-service 后刷新本页。</CardDescription>
              </div>
            </CardHeader>
          </Card>
        ) : (
          <>
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-[var(--text-muted)]">当前浏览器提供方</span>
                    <StatusBadge tone="info">
                      {activeProvider === "ziniao" ? "紫鸟 / ZClaw" : "CloakBrowser"}
                    </StatusBadge>
                    <StatusBadge tone={ziniaoLoading ? "info" : liveZiniao.available ? "success" : "warning"}>
                      紫鸟客户端：{ziniaoLoading ? "正在检查" : liveZiniao.available ? `可用（${liveZiniao.stores.length} 家可绑定）` : "不可用"}
                    </StatusBadge>
                  </div>
                  {!liveZiniao.available && liveZiniao.diagnostic ? (
                    <p className="text-xs text-[var(--status-warning-text)]">
                      紫鸟诊断：{liveZiniao.diagnostic}
                    </p>
                  ) : null}
                </div>
                <Link href="/settings" prefetch={false} className="text-xs font-medium text-[var(--accent-brand)] hover:underline">
                  切换浏览器提供方 →
                </Link>
              </CardContent>
            </Card>

            <Card className="overflow-hidden">
              <div className="grid lg:grid-cols-[minmax(0,1fr)_18rem]">
                <form action="/api/publishing/stores?returnTo=/stores" method="post" className="space-y-3 p-5">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">新增店铺</p>
                    <h2 className="mt-0.5 text-lg font-semibold text-[var(--text-primary)]">创建新 SHEIN 店铺</h2>
                    <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
                      {activeProvider === "ziniao"
                        ? "选择对应的紫鸟店铺后保存即可直接打开登录窗口；也可先创建店铺，稍后再绑定紫鸟。"
                        : "保存后将打开此店专属 CloakBrowser 登录窗口；店铺唯一 ID 决定 Profile 与指纹。"}
                    </p>
                  </div>
                  <input type="hidden" name="platform" value="shein-us-marketplace" />
                  <input type="hidden" name="activeProvider" value={activeProvider} />
                  <FormField label="店铺名称" htmlFor="store-name">
                    <input id="store-name" name="name" required placeholder="例如：SHEIN 美国女鞋店" className={inputControlClass} />
                  </FormField>
                  <FormField label="SHEIN 店铺唯一 ID" htmlFor="store-platform-id">
                    <input id="store-platform-id" name="platformStoreId" required placeholder="例如：GS1234567" className={inputControlClass} />
                  </FormField>
                  {activeProvider === "ziniao" ? (
                    <FormField label="绑定紫鸟 SHEIN 店铺（可选，选定后立即打开登录）" htmlFor="store-ziniao-id">
                      <select
                        id="store-ziniao-id"
                        name="externalStoreId"
                        disabled={!liveZiniao.available}
                        defaultValue=""
                        className={selectControlClass}
                      >
                        <option value="">
                          {ziniaoLoading ? "正在加载紫鸟店铺" : liveZiniao.available ? "暂不绑定（先创建店铺）" : "紫鸟不可用，将先创建店铺"}
                        </option>
                        {liveZiniao.stores.map((option) => {
                          const owner = boundZiniaoOwners.get(option.externalStoreId);
                          return (
                            <option
                              key={option.externalStoreId}
                              value={option.externalStoreId}
                              disabled={Boolean(owner)}
                            >
                              {owner ? `${option.name}（已绑定到 ${owner.storeName}）` : option.name}
                            </option>
                          );
                        })}
                      </select>
                    </FormField>
                  ) : null}
                  <FormField
                    label={activeProvider === "cloak" ? "固定美国住宅代理" : "固定美国住宅代理（切回 CloakBrowser 时使用，可选）"}
                    htmlFor="store-proxy-url"
                  >
                    <input
                      id="store-proxy-url"
                      name="proxyUrl"
                      type="url"
                      required={activeProvider === "cloak"}
                      placeholder="例如：http://127.0.0.1:7903"
                      className={inputControlClass}
                    />
                  </FormField>
                  <Button variant="primary" type="submit" disabled={!livePublishingAvailable}>
                    {activeProvider === "ziniao" ? "创建 SHEIN 店铺" : "创建并连接 SHEIN 店铺"}
                  </Button>
                </form>
                <aside className="border-t border-[var(--border-default)] bg-[var(--bg-subtle)] p-5 lg:border-l lg:border-t-0">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">隔离原则</p>
                  <p className="mt-2 text-lg font-semibold text-[var(--text-primary)]">一店一 Profile + IP</p>
                  <p className="mt-2 text-[13px] leading-6 text-[var(--text-secondary)]">
                    同时连接多家店时，浏览器会打开独立窗口，并校验卖家后台店铺唯一 ID，不共享 Cookie、缓存或代理配置。
                  </p>
                </aside>
              </div>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <CardTitle>已管理店铺</CardTitle>
                  {stores.some(hasActiveStoreRecovery) ? (
                    <span className="text-xs font-normal text-[var(--status-info-text)]">
                      正在自动检测登录状态…
                    </span>
                  ) : null}
                </div>
                <span className="font-mono text-xs font-medium text-[var(--text-muted)]">{String(stores.length).padStart(2, "0")}</span>
              </CardHeader>
              <CardContent>
                {stores.length ? (
                  <div className="grid gap-3 lg:grid-cols-2">
                    {stores.map((store) => (
                      <StoreCard
                        key={store.storeId}
                        store={store}
                        ziniaoStores={liveZiniao.stores}
                        ziniaoAvailable={liveZiniao.available}
                        ziniaoLoading={ziniaoLoading}
                        ziniaoDiagnostic={liveZiniao.diagnostic}
                        boundZiniaoOwners={boundZiniaoOwners}
                        activeProvider={activeProvider}
                        publishingAvailable={livePublishingAvailable}
                        onRefresh={refreshStores}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)] p-4 text-sm text-[var(--text-muted)]">
                    还没有店铺。先填写 SHEIN 店铺唯一 ID，然后在打开的专属窗口完成登录。
                  </p>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </PageShell>
  );
}

function StoreCard({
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
          placeholder={activeProvider === "cloak" ? "http://127.0.0.1:7903（必填）" : "http://127.0.0.1:7903（Cloak 代理，可选）"}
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
