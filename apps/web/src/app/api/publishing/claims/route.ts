import { randomUUID } from "node:crypto";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { seeOtherRedirect } from "@/lib/route-redirect";

export async function POST(request: Request) {
  const form = await request.formData();
  const sourceProductIds = form.getAll("sourceProductId").map(String);
  const storeIds = form.getAll("storeId").map(String);
  const categoryId = String(form.get("categoryId") ?? "");
  const targets = sourceProductIds.flatMap((sourceProductId) =>
    storeIds.map((storeId) => ({
      sourceProductId,
      storeId,
      ...(categoryId ? { categoryId } : {}),
    })));
  const response = await publishingServiceFetch("/v1/claims", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
    body: JSON.stringify({ targets }),
  });
  if (!response.ok) return publishingActionRedirect(request.url, response, "批量认领已创建");
  const body = await response.json() as {
    items?: Array<{ ok?: boolean; code?: string }>;
  };
  const items = Array.isArray(body.items) ? body.items : [];
  const succeeded = items.filter((item) => item.ok !== false).length;
  const failures = items.filter((item) => item.ok === false);
  const url = new URL("/publishing", request.url);
  url.searchParams.set(
    "success",
    failures.length
      ? `认领完成：${succeeded} 个成功，${failures.length} 个失败（${failures.map(({ code }) => code ?? "unknown").join("、")}）`
      : `认领完成：${succeeded} 个目标已创建或复用`,
  );
  return seeOtherRedirect(url);
}
