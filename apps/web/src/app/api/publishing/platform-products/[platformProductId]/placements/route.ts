import { randomUUID } from "node:crypto";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { seeOtherRedirect } from "@/lib/route-redirect";

export async function POST(request: Request, { params }: { params: Promise<{ platformProductId: string }> }) {
  const form = await request.formData();
  const { platformProductId } = await params;
  const categoryId = String(form.get("categoryId") ?? "");
  const wantsJson = request.headers.get("accept")?.includes("application/json");
  try {
    const response = await publishingServiceFetch(`/v1/platform-products/${encodeURIComponent(platformProductId)}/placements`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
      body: JSON.stringify({ storeId: String(form.get("storeId") ?? ""), ...(categoryId ? { categoryId } : {}) }),
    });
    if (wantsJson) {
      const result = await response.json() as { detail?: string; items?: Array<{ ok?: boolean; detail?: string }> };
      if (!response.ok) return Response.json({ ok: false, detail: result.detail || "添加店铺失败。", resultUnknown: response.status >= 500 }, { status: response.status });
      const item = result.items?.[0];
      if (item?.ok === false) return Response.json({ ok: false, detail: item.detail || "添加店铺失败。" }, { status: 409 });
      if (item?.ok !== true) throw new Error("Unexpected placement result");
      return Response.json({ ok: true });
    }
    if (!response.ok) return publishingActionRedirect(request.url, response, "派发发布草稿失败");
    return seeOtherRedirect("/publishing/platform-products?success=已派发到发布草稿");
  } catch (error) {
    if (!wantsJson) throw error;
    return Response.json({ ok: false, resultUnknown: true, detail: "未能确认添加结果，请关闭弹窗并刷新列表确认后再操作。" }, { status: 502 });
  }
}
