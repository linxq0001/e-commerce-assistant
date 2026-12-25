"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { inputControlClass, textareaControlClass } from "@/components/ui/form-field";

export function CollectionBatchForms() {
  const router = useRouter();
  const [busy, setBusy] = useState<"urls" | "list" | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  async function submitUrls(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const raw = String(new FormData(form).get("urls") ?? "");
    const urls = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!urls.length) return;
    setBusy("urls");
    setNotice(null);
    try {
      const res = await fetch("/api/collection/batches", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        },
        body: JSON.stringify({ urls }),
      });
      const body = await res.json().catch(() => null) as { detail?: string; batchId?: string } | null;
      if (!res.ok) {
        setNotice({ tone: "danger", text: body?.detail ?? "创建采集批次失败。" });
        return;
      }
      form.reset();
      setNotice({ tone: "success", text: `已创建采集批次 ${body?.batchId ?? ""}，正在排队执行。` });
      router.refresh();
    } catch {
      setNotice({ tone: "danger", text: "请求失败，请稍后重试。" });
    } finally {
      setBusy(null);
    }
  }

  async function submitList(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const listUrl = String(new FormData(form).get("listUrl") ?? "").trim();
    if (!listUrl) return;
    setBusy("list");
    setNotice(null);
    try {
      const res = await fetch("/api/collection/batches", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        },
        body: JSON.stringify({ listUrl }),
      });
      const body = await res.json().catch(() => null) as { detail?: string; batchId?: string } | null;
      if (!res.ok) {
        setNotice({ tone: "danger", text: body?.detail ?? "创建列表采集失败。" });
        return;
      }
      form.reset();
      setNotice({ tone: "success", text: `已创建列表发现批次 ${body?.batchId ?? ""}。` });
      router.refresh();
    } catch {
      setNotice({ tone: "danger", text: "请求失败，请稍后重试。" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid lg:grid-cols-[1.25fr_0.75fr]">
      <form onSubmit={submitUrls} className="p-5">
        <p className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">详情 URL</p>
        <h2 className="mt-1 text-lg font-semibold text-[var(--text-primary)]">创建采集批次</h2>
        <label htmlFor="collection-urls" className="mt-3 block text-[13px] font-medium text-[var(--text-secondary)]">
          每行一个商品详情 URL
        </label>
        <textarea
          id="collection-urls"
          name="urls"
          required
          rows={4}
          placeholder={"https://detail.1688.com/offer/…\nhttps://us.shein.com/…-p-….html"}
          className={`${textareaControlClass} mt-1.5 resize-y font-mono text-[13px] leading-6`}
        />
        {notice ? (
          <p
            role={notice.tone === "danger" ? "alert" : "status"}
            className={`mt-2 text-xs ${notice.tone === "danger" ? "text-[var(--status-danger-text)]" : "text-[var(--status-success-text)]"}`}
          >
            {notice.text}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-[var(--text-muted)]">最多 100 件；重复、无效与失败项目分别显示。</p>
          <Button type="submit" variant="primary" disabled={busy !== null}>
            {busy === "urls" ? "提交中…" : "开始采集"}
          </Button>
        </div>
      </form>

      <form
        onSubmit={submitList}
        className="border-t border-[var(--border-default)] bg-[var(--bg-subtle)] p-5 lg:border-l lg:border-t-0"
      >
        <p className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">店铺 / 分类列表</p>
        <h3 className="mt-1 text-base font-semibold text-[var(--text-primary)]">按明确分页发现</h3>
        <p className="mt-1.5 text-xs leading-5 text-[var(--text-secondary)]">
          只收集当前列表直接指向的商品，不进入搜索结果、推荐内容或其他列表。
        </p>
        <label htmlFor="collection-list-url" className="mt-4 block text-[13px] font-medium text-[var(--text-secondary)]">
          列表 URL
        </label>
        <input
          id="collection-list-url"
          name="listUrl"
          type="url"
          required
          placeholder="https://…/category/…"
          className={`${inputControlClass} mt-1.5 font-mono text-[13px]`}
        />
        <Button type="submit" variant="outline" className="mt-3 w-full" disabled={busy !== null}>
          {busy === "list" ? "提交中…" : "发现列表商品"}
        </Button>
      </form>
    </div>
  );
}
