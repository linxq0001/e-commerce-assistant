import { Suspense } from "react";
import { SheinOpenApiCallbackClient } from "@/components/shein-openapi-callback-client";

export const dynamic = "force-dynamic";

export default function SheinOpenApiCallbackPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-[var(--text-muted)]">正在加载授权回调…</div>}>
      <SheinOpenApiCallbackClient />
    </Suspense>
  );
}
