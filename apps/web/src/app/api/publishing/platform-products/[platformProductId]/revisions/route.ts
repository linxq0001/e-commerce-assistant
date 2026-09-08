import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";

export async function POST(request: Request, { params }: { params: Promise<{ platformProductId: string }> }) {
  const form = await request.formData();
  const { platformProductId } = await params;
  const enabledSkuIds = new Set(form.getAll("enabledSkuId").map(String));
  const skuNames = form.getAll("skuName").map(String);
  const skus = form.getAll("skuSourceId").map((value, index) => ({
    sourceSkuId: String(value),
    name: skuNames[index] ?? "",
    enabled: enabledSkuIds.has(String(value)),
  }));
  const mediaSkcIds = form.getAll("mediaAssignmentSkcId").map(String);
  const mediaAssignments = form.getAll("mediaAssignmentSourceAssetRef").map((value, index) => ({
    sourceAssetRef: String(value),
    skcId: mediaSkcIds[index] || null,
  }));
  const response = await publishingServiceFetch(`/v1/platform-products/${encodeURIComponent(platformProductId)}/revisions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: { value: String(form.get("title") ?? "") },
      description: { value: String(form.get("description") ?? "") },
      skus,
      ...(mediaAssignments.length ? { mediaAssignments } : {}),
    }),
  });
  if (!response.ok) return publishingActionRedirect(request.url, response, "平台商品编辑失败");
  const returnPath = String(form.get("returnPath") ?? "");
  const redirect = new URL(
    returnPath.startsWith("/collection/products/") ? returnPath : "/publishing/platform-products",
    request.url,
  );
  const returnPlatform = String(form.get("returnPlatform") ?? "");
  if (returnPlatform) redirect.searchParams.set("platform", returnPlatform);
  redirect.searchParams.set("success", "平台商品内容已保存");
  return Response.redirect(redirect, 303);
}
