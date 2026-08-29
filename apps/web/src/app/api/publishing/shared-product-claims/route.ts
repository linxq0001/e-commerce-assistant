import { randomUUID } from "node:crypto";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(request: Request) {
  const form = await request.formData();
  const sourceProductIds = [...new Set(
    form.getAll("sourceProductId").map(String).map((id) => id.trim()).filter(Boolean),
  )];
  const platform = String(form.get("platform") ?? "").trim();
  const returnSearch = String(form.get("returnSearch") ?? "");
  if (!sourceProductIds.length || !platform) return sharedPoolRedirect(request.url, "error", "请选择商品和目标平台。", returnSearch);

  const response = await publishingServiceFetch("/v1/platform-products/claims", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
    body: JSON.stringify({ sourceProductIds, platform }),
  });
  if (!response.ok) return sharedPoolErrorRedirect(request.url, response, returnSearch);

  const body = await response.json() as { items?: Array<{ existing?: boolean; ok?: boolean }> };
  const items = Array.isArray(body.items) ? body.items : [];
  const failures = items.filter((item) => item.ok === false).length;
  const existing = items.filter((item) => item.ok !== false && item.existing).length;
  const created = items.filter((item) => item.ok !== false && !item.existing).length;
  const summary = failures
    ? `认领完成：${created} 个新增，${existing} 个已存在，${failures} 个失败`
    : `认领完成：${created} 个新增，${existing} 个已存在`;
  return sharedPoolRedirect(request.url, failures ? "error" : "notice", summary, returnSearch);
}

async function sharedPoolErrorRedirect(requestUrl: string, response: Response, returnSearch: string): Promise<Response> {
  let detail = "发布服务未能完成认领。";
  try {
    const body = await response.json() as { detail?: unknown };
    if (typeof body.detail === "string") detail = body.detail;
  } catch {
    // Preserve a safe generic message for non-JSON service responses.
  }
  return sharedPoolRedirect(requestUrl, "error", detail, returnSearch);
}

function sharedPoolRedirect(requestUrl: string, field: "notice" | "error", message: string, returnSearch: string): Response {
  const url = new URL("/shared-products", requestUrl);
  const requested = new URLSearchParams(returnSearch);
  for (const key of ["platform", "standardCategoryId", "qualityIssue", "archived", "offset"] as const) {
    const value = requested.get(key);
    if (value) url.searchParams.set(key, value);
  }
  url.searchParams.set(field, message);
  return Response.redirect(url, 303);
}
