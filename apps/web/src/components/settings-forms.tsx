"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { AlertBanner } from "@/components/ui/alert-banner";
import { Button } from "@/components/ui/button";
import { checkboxControlClass, inputControlClass, selectControlClass } from "@/components/ui/form-field";

export function BrowserProviderForm({
  initialProvider,
  initialHeadless = true,
  ziniaoAvailable,
}: {
  initialProvider: string;
  initialHeadless?: boolean;
  ziniaoAvailable: boolean;
}) {
  const router = useRouter();
  const [provider, setProvider] = useState(initialProvider);
  const [headless, setHeadless] = useState(initialHeadless);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/browser-settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ activeProvider: provider, headless }),
      });
      const body = await res.json().catch(() => null) as { detail?: string } | null;
      if (!res.ok) {
        setMessage({ tone: "danger", text: body?.detail ?? "保存浏览器设置失败。" });
        return;
      }
      setMessage({ tone: "success", text: "浏览器设置已保存，下一条任务立即生效。" });
      router.refresh();
    } catch {
      setMessage({ tone: "danger", text: "请求失败，请稍后重试。" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <select
          name="activeProvider"
          aria-label="店铺浏览器提供方"
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
          className={`${selectControlClass} max-w-xs`}
        >
          <option value="cloak">CloakBrowser</option>
          <option value="ziniao" disabled={!ziniaoAvailable}>紫鸟 / ZClaw</option>
        </select>
        <Button variant="primary" type="submit" disabled={busy}>
          {busy ? "保存中…" : "保存并应用"}
        </Button>
      </div>
      <label className="flex items-start gap-2 text-[13px] text-[var(--text-secondary)]">
        <input
          type="checkbox"
          name="headless"
          checked={headless}
          onChange={(e) => setHeadless(e.target.checked)}
          className={`${checkboxControlClass} mt-0.5`}
        />
        <span>
          <span className="font-medium text-[var(--text-primary)]">后台浏览器使用无头模式（推荐）</span>
          <span className="mt-0.5 block text-xs leading-5 text-[var(--text-muted)]">
            开启后，采集、自动选品、1688 图搜、物流同步等 CloakBrowser / Playwright 任务在后台静默运行，不抢占前台窗口；需要排查页面或手动调试时取消勾选，保存后下一条任务立即生效，无需改文件或重启本地代理。
          </span>
        </span>
      </label>
      {message ? <AlertBanner tone={message.tone}>{message.text}</AlertBanner> : null}
    </form>
  );
}

export function SheinCategoryCollectorForm({
  stores,
  pendingCount,
}: {
  stores: Array<{ storeId: string; name: string; connectionStatus: string }>;
  pendingCount: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const storeId = String(formData.get("storeId") ?? "").trim();
    const category = String(formData.get("category") ?? "").trim();
    const refresh = formData.get("refresh") === "on";
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/publishing/category-collections", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          storeId,
          ...(category ? { category } : {}),
          refresh,
        }),
      });
      const body = await res.json().catch(() => null) as { detail?: string } | null;
      if (!res.ok) {
        setMessage({ tone: "danger", text: body?.detail ?? "启动类目采集失败。" });
        return;
      }
      setMessage({ tone: "success", text: "已提交类目树同步与字段采集任务。" });
      router.refresh();
    } catch {
      setMessage({ tone: "danger", text: "请求失败，请稍后重试。" });
    } finally {
      setBusy(false);
    }
  }

  async function onCancel() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/publishing/category-collections/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ platform: "shein-us-marketplace" }),
      });
      const body = await res.json().catch(() => null) as { detail?: string } | null;
      if (!res.ok) {
        setMessage({ tone: "danger", text: body?.detail ?? "暂停采集失败。" });
        return;
      }
      setMessage({ tone: "success", text: "已暂停排队中的采集任务。" });
      router.refresh();
    } catch {
      setMessage({ tone: "danger", text: "请求失败，请稍后重试。" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <form onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-2">
        <select name="storeId" required aria-label="选择店铺" className={selectControlClass}>
          {stores.length
            ? stores.map((store) => (
              <option key={store.storeId} value={store.storeId}>
                {store.name}（{store.connectionStatus === "connected" ? "已连接" : store.connectionStatus}）
              </option>
            ))
            : <option value="">还没有 SHEIN 店铺</option>}
        </select>
        <input
          name="category"
          placeholder="类目名称、类目 ID 或发布范围（女鞋 / 女装 / 女士胸针）；留空 = 全部末级类目"
          className={inputControlClass}
        />
        <label className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)] sm:col-span-2">
          <input type="checkbox" name="refresh" className={checkboxControlClass} />
          重新采集本地已有的类目（用当前接口重刷字段方案）
        </label>
        <div className="flex flex-wrap items-center gap-2.5 sm:col-span-2">
          <Button variant="primary" type="submit" disabled={!stores.length || busy}>
            {busy ? "提交中…" : "同步类目树并采集字段"}
          </Button>
          {pendingCount ? (
            <Button variant="outline" type="button" disabled={busy} onClick={onCancel}>
              暂停排队中的采集
            </Button>
          ) : null}
        </div>
      </form>
      {message ? <AlertBanner tone={message.tone}>{message.text}</AlertBanner> : null}
    </div>
  );
}
