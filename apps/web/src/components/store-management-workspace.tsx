"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertBanner } from "@/components/ui/alert-banner";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, inputControlClass, selectControlClass } from "@/components/ui/form-field";
import { PageShell } from "@/components/ui/page-shell";
import { hasActiveStoreRecovery, StoreCard } from "@/components/stores/store-card";
import type { StoreManagementSnapshot } from "@/lib/store-management-data";
import type { BrowserSettings, ManagedStore, ZiniaoStoreOption } from "@/lib/store-service-client";

export { hasActiveStoreRecovery };

const recoveryPollIntervalMs = 3_000;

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
      const [response, publishingResponse] = await Promise.all([
        fetch("/api/stores", { cache: "no-store" }),
        fetch("/api/publishing/target-stores", { cache: "no-store" }).catch(() => null),
      ]);
      if (!response.ok) return;
      const snapshot = await response.json() as {
        available?: boolean;
        publishingAvailable?: boolean;
        stores?: ManagedStore[];
        items?: ManagedStore[];
        browserSettings?: BrowserSettings;
        ziniao?: { available: boolean; stores: ZiniaoStoreOption[]; diagnostic?: string };
      };
      const rawStores = Array.isArray(snapshot.stores)
        ? snapshot.stores
        : Array.isArray(snapshot.items)
          ? snapshot.items
          : undefined;
      if (!rawStores) return;
      type PublishingStoreMeta = {
        storeId: string;
        submissionMode?: string;
        firstListingEnabled?: boolean;
        firstListingImmediate?: boolean;
        defaults?: Record<string, string>;
      };
      let publishingByStore: Map<string, PublishingStoreMeta> | undefined;
      if (publishingResponse?.ok) {
        const pubBody = await publishingResponse.json().catch(() => null) as { items?: unknown } | null;
        if (Array.isArray(pubBody?.items)) {
          publishingByStore = new Map(
            pubBody.items
              .filter((item): item is PublishingStoreMeta =>
                Boolean(item) && typeof item === "object" && typeof (item as PublishingStoreMeta).storeId === "string",
              )
              .map((item) => [item.storeId, item]),
          );
        }
      }
      const newlyConnected = rawStores.filter(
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
      setPolled((prev) => {
        const fallbackByStore = new Map((prev?.stores ?? data.stores).map((store) => [store.storeId, store]));
        const nextStores: ManagedStore[] = rawStores.map((store) => {
          const pub = publishingByStore?.get(store.storeId);
          if (publishingByStore) {
            return {
              ...store,
              ...(pub?.submissionMode ? { submissionMode: pub.submissionMode } : {}),
              ...(pub?.firstListingEnabled ? { firstListingEnabled: true } : {}),
              ...(pub?.firstListingImmediate !== undefined ? { firstListingImmediate: pub.firstListingImmediate } : {}),
              ...(pub?.defaults ? { defaults: pub.defaults } : {}),
            };
          }
          const fallback = fallbackByStore.get(store.storeId);
          const fallbackImmediate = store.firstListingImmediate ?? fallback?.firstListingImmediate;
          return {
            ...store,
            ...(store.submissionMode ?? fallback?.submissionMode ? { submissionMode: store.submissionMode ?? fallback!.submissionMode } : {}),
            ...(store.firstListingEnabled ?? fallback?.firstListingEnabled ? { firstListingEnabled: true } : {}),
            ...(fallbackImmediate !== undefined ? { firstListingImmediate: fallbackImmediate } : {}),
            ...(store.defaults ?? fallback?.defaults ? { defaults: store.defaults ?? fallback!.defaults } : {}),
          };
        });
        return {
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
            : publishingByStore
              ? { publishingAvailable: true }
              : prev?.publishingAvailable !== undefined ? { publishingAvailable: prev.publishingAvailable } : {}),
          ...(notice ? { liveNotice: notice } : prev?.liveNotice ? { liveNotice: prev.liveNotice } : {}),
        };
      });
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
        <AlertBanner tone="warning" title="发布服务暂不可用">
          店铺列表已加载，但新建店铺、发起连接、保存发布默认值、切换提交模式与删除店铺需要统一 API 服务可用后才能提交。
        </AlertBanner>
      ) : null}
    </div>
  );

  return (
    <PageShell
      width="narrow"
      eyebrow="基础与系统"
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
                <CardDescription>启动统一 API 服务后刷新本页。</CardDescription>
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
                <form
                  className="space-y-3 p-5"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    const form = event.currentTarget;
                    const formData = new FormData(form);
                    const externalStoreId = String(formData.get("externalStoreId") ?? "").trim();
                    const proxyUrl = String(formData.get("proxyUrl") ?? "").trim();
                    const payload = {
                      platform: "shein-us-marketplace",
                      name: String(formData.get("name") ?? "").trim(),
                      platformStoreId: String(formData.get("platformStoreId") ?? "").trim(),
                      ...(proxyUrl ? { proxyUrl } : {}),
                    };
                    const res = await fetch("/api/stores", {
                      method: "POST",
                      headers: {
                        "content-type": "application/json",
                        "idempotency-key": crypto.randomUUID(),
                      },
                      body: JSON.stringify(payload),
                    });
                    const body = await res.json().catch(() => null) as {
                      storeId?: string;
                      store?: { storeId?: string };
                      detail?: string;
                    } | null;
                    if (!res.ok) {
                      toast.error(body?.detail || "创建店铺失败，请检查输入。");
                      return;
                    }
                    toast.success("已创建店铺");
                    const createdStoreId = body?.storeId ?? body?.store?.storeId;
                    if (externalStoreId && createdStoreId) {
                      await fetch(`/api/stores/${encodeURIComponent(createdStoreId)}/browser-bindings/ziniao`, {
                        method: "PUT",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ externalStoreId }),
                      });
                    }
                    form.reset();
                    await refreshStores();
                  }}
                >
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
                      placeholder="例如：代理服务器地址"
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
