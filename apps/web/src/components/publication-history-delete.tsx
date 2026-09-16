"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * 删除发布历史只是一次本地重新发布授权：平台商品不会被删除或下架。
 * 这两句风险说明是确认面板必须展示的内容，写在一处避免文案走样。
 */
export const publicationHistoryRemovalRisks = [
  "这只会解除本地的重复发布限制，不会删除、下架或修改目标平台上的商品。",
  "移除后同一货号可以再次发布到这家店铺，可能在平台产生重复商品。",
] as const;

/**
 * 确认删除前，运营人员要能核对这条记录到底是谁、发到了哪里。
 */
export function publicationHistoryRemovalFields(input: {
  platformLabel: string;
  storeName: string;
  productCode: string;
  platformProductId: string | null;
}) {
  return [
    { label: "平台", value: input.platformLabel },
    { label: "店铺", value: input.storeName },
    { label: "货号", value: input.productCode || "无货号" },
    { label: "平台商品 ID", value: input.platformProductId ?? "无" },
  ];
}

export function PublicationHistoryDelete({
  historyId,
  productCode,
  storeName,
  platformLabel,
  platformProductId,
  deletable,
  result,
}: {
  historyId: string;
  productCode: string;
  storeName: string;
  platformLabel: string;
  platformProductId: string | null;
  deletable: boolean;
  result: string;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>();

  if (!deletable) {
    return (
      <div className="lg:col-start-4 lg:text-right">
        <button
          type="button"
          disabled
          title={`${result} 的记录还不能删除：先同步平台状态或先在调度台结束任务。`}
          className="rounded-full border border-[#e2cfd0] px-4 py-2 text-xs font-semibold text-[#a9999f]"
        >
          不可删除
        </button>
        <p className="mt-2 max-w-56 text-xs leading-5 text-[#835c71] lg:ml-auto">
          {result} 还没有明确结果，先同步平台状态或先在调度台结束任务。
        </p>
      </div>
    );
  }

  return (
    <div className={confirming ? "lg:col-span-full" : "lg:col-start-4 lg:text-right"}>
      {confirming ? (
        <div className="rounded-2xl border border-[#cbaeb5] bg-[#fffaf7] p-4 text-left">
          <h3 className="text-sm font-semibold">删除前请确认这条记录</h3>
          <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs text-[#835c71] sm:grid-cols-2 lg:grid-cols-4">
            {publicationHistoryRemovalFields({ platformLabel, storeName, productCode, platformProductId })
              .map((field) => (
                <div key={field.label} className="flex gap-2 sm:block">
                  <dt className="shrink-0 sm:text-[11px]">{field.label}</dt>
                  <dd className="min-w-0 break-all text-[#351b35]">{field.value}</dd>
                </div>
              ))}
          </dl>
          {publicationHistoryRemovalRisks.map((risk) => (
            <p key={risk} className="mt-2 text-xs leading-5 text-[#7b283a]">{risk}</p>
          ))}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={async () => {
                setPending(true);
                setError(undefined);
                try {
                  const response = await fetch(
                    `/api/publishing/publication-history/${encodeURIComponent(historyId)}`,
                    { method: "DELETE" },
                  );
                  if (!response.ok) {
                    const body = await response.json().catch(() => ({})) as { detail?: string; code?: string };
                    setError(body.detail ?? body.code ?? "删除失败，请稍后重试。");
                    return;
                  }
                  router.refresh();
                } catch {
                  setError("发布服务暂不可用，请稍后重试。");
                } finally {
                  setPending(false);
                }
              }}
              className="rounded-full bg-[#7b283a] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
            >
              {pending ? "正在删除…" : "确认删除历史"}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="rounded-full border border-[#cbaeb5] px-4 py-2 text-xs font-semibold text-[#351b35]"
            >
              取消
            </button>
            <span className="text-xs text-[#835c71]">原发布尝试与平台商品 ID 会保留在审计里。</span>
          </div>
          {error ? <p role="alert" className="mt-2 text-xs leading-5 text-[#7b283a]">{error}</p> : null}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="rounded-full border border-[#7b283a] px-4 py-2 text-xs font-semibold text-[#7b283a]"
        >
          删除历史
        </button>
      )}
    </div>
  );
}
