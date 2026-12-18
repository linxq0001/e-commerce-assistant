"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AlertBanner } from "@/components/ui/alert-banner";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageShell } from "@/components/ui/page-shell";
import { extractStoreIdFromState } from "@/lib/shein-callback-parser";

export function SheinOpenApiCallbackClient() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const startedRef = useRef(false);
  const tempToken = searchParams.get("tempToken")?.trim()
    || searchParams.get("temp_token")?.trim()
    || "";
  const state = searchParams.get("state")?.trim() || "";
  const storeId = extractStoreIdFromState(state);

  const initialError = !tempToken
    ? "回调参数中缺少 tempToken，请返回店铺管理页重新发起授权。"
    : !storeId
      ? "回调参数中缺少有效的店铺标识（state=store:<storeId>），请复制地址栏中的 tempToken 返回店铺管理页手动粘贴完成授权。"
      : null;

  const [status, setStatus] = useState<"loading" | "success" | "error">(initialError ? "error" : "loading");
  const [message, setMessage] = useState(initialError ?? "正在向 SHEIN OpenAPI 换取店铺授权凭证…");

  useEffect(() => {
    if (!tempToken || !storeId) return;
    if (startedRef.current) return;
    startedRef.current = true;

    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(
          `/api/stores/${encodeURIComponent(storeId)}/openapi/exchange-token`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ tempToken }),
          },
        );
        const payload = await response.json().catch(() => ({})) as {
          openKeyId?: string;
          detail?: string;
        };
        if (cancelled) return;
        if (!response.ok) {
          setStatus("error");
          setMessage(payload.detail?.trim() || "换取 SHEIN OpenAPI 凭证失败，请重试或检查 IP 白名单配置。");
          return;
        }
        setStatus("success");
        const successText = `SHEIN OpenAPI 授权已完成（openKeyId: ${payload.openKeyId ?? "已保存"}）。`;
        setMessage(successText);
        router.replace(`/stores?success=${encodeURIComponent(successText)}`);
      } catch {
        if (cancelled) return;
        setStatus("error");
        setMessage("无法连接到本地服务，请确认 web 与 store-service 正在运行。");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [router, storeId, tempToken]);

  return (
    <PageShell
      width="narrow"
      eyebrow="SHEIN OpenAPI"
      title="店铺授权回调"
      description="自动接收 SHEIN 开放平台回调的 tempToken 并完成店铺凭证保存。"
    >
      <Card>
        <CardHeader>
          <div>
            <CardTitle>
              {status === "loading" ? "正在完成授权…" : status === "success" ? "授权成功" : "授权未完成"}
            </CardTitle>
            <CardDescription>
              {storeId ? `目标店铺 ID：${storeId}` : "未识别到目标店铺"}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <AlertBanner tone={status === "success" ? "success" : status === "error" ? "danger" : "info"}>
            {message}
          </AlertBanner>
          <div className="flex flex-wrap gap-2">
            <Link href="/stores" prefetch={false} className={buttonVariants({ variant: "primary" })}>
              返回店铺管理
            </Link>
          </div>
        </CardContent>
      </Card>
    </PageShell>
  );
}
