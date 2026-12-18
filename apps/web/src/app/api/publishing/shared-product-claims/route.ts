import { randomUUID } from "node:crypto";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import {
  sharedPoolRedirect,
  sharedPoolServiceErrorRedirect,
} from "@/lib/collection-route-response";

export async function POST(request: Request) {
  const form = await request.formData();
  const sourceProductIds = [...new Set(
    form.getAll("sourceProductId").map(String).map((id) => id.trim()).filter(Boolean),
  )];
  const platform = String(form.get("platform") ?? "").trim();
  const returnSearch = String(form.get("returnSearch") ?? "");
  if (!sourceProductIds.length || !platform) return sharedPoolRedirect(request.url, "error", "请选择商品和目标平台。", returnSearch);

  const response = await publishingServiceFetch("/v1/platform-drafts/claims", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
    body: JSON.stringify({ sourceProductIds, platform }),
  });
  const json = request.headers.get("accept") === "application/json";
  if (json && !response.ok) {
    const problem = await response.json().catch(() => null) as { detail?: string } | null;
    return Response.json({ detail: problem?.detail || "发布服务未能生成草稿" }, { status: response.status });
  }
  if (!response.ok) return sharedPoolServiceErrorRedirect(request.url, response, returnSearch, "发布服务未能完成认领。");

  const body = await response.json() as { items?: Array<{ existing?: boolean; ok?: boolean; detail?: string; platformProductId?: string }> };
  const items = Array.isArray(body.items) ? body.items : [];
  if (json) {
    const item = items[0];
    if (items.length !== 1 || !item?.platformProductId || item.ok === false) {
      return Response.json({ detail: item?.detail || "未取得草稿，请刷新核对" }, { status: 422 });
    }
    return Response.json({ draftId: item.platformProductId, existing: !!item.existing });
  }
  const failures = items.filter((item) => item.ok === false).length;
  const existing = items.filter((item) => item.ok !== false && item.existing).length;
  const created = items.filter((item) => item.ok !== false && !item.existing).length;
  const summary = failures
    ? `认领完成：${created} 个新增，${existing} 个已存在，${failures} 个失败`
    : `认领完成：${created} 个新增，${existing} 个已存在`;
  return sharedPoolRedirect(request.url, failures ? "error" : "notice", summary, returnSearch);
}
