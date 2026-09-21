import { collectionServiceFetch } from "@/lib/collection-service-client";
import {
  sharedPoolRedirect,
  sharedPoolServiceErrorRedirect,
} from "@/lib/collection-route-response";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const form = await request.formData();
  const sourceProductIds = [...new Set(
    form.getAll("sourceProductId").map(String).map((id) => id.trim()).filter(Boolean),
  )];
  const returnSearch = String(form.get("returnSearch") ?? "");
  if (!sourceProductIds.length) {
    return sharedPoolRedirect(request.url, "error", "请选择要删除的商品。", returnSearch);
  }

  const response = await collectionServiceFetch("/v1/shared-products/delete", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceProductIds }),
  });
  if (!response.ok) {
    return sharedPoolServiceErrorRedirect(request.url, response, returnSearch, "采集服务未能完成删除。");
  }

  const body = await response.json() as { deleted?: unknown; missing?: unknown };
  const deleted = Array.isArray(body.deleted) ? body.deleted.length : 0;
  const missing = Array.isArray(body.missing) ? body.missing.length : 0;
  const summary = missing
    ? `已删除 ${deleted} 件商品，${missing} 件不存在`
    : `已删除 ${deleted} 件商品`;
  return sharedPoolRedirect(request.url, "notice", summary, returnSearch);
}
