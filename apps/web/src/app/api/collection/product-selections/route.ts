import { selectionServiceFetch } from "@/lib/selection-service-client";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const formData = await request.formData();
  const wantsJson = request.headers.get("accept")?.includes("application/json");
  const forwarderId = String(formData.get("forwarderId") ?? "").trim();
  const body = {
    category: String(formData.get("category") ?? ""),
    productCode: String(formData.get("productCode") ?? ""),
    supplierProductUrl: String(formData.get("supplierProductUrl") ?? ""),
    supplierPriceCny: Number(formData.get("supplierPriceCny")),
    weightKg: Number(formData.get("weightKg")),
    competitorProductUrl: String(formData.get("competitorProductUrl") ?? ""),
    competitorPriceUsd: Number(formData.get("competitorPriceUsd")),
    ...(forwarderId ? { forwarderId } : {}),
  };
  const response = await selectionServiceFetch("/v1/product-selections", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": String(formData.get("selectionKey") ?? ""),
    },
    body: JSON.stringify(body),
  });
  if (wantsJson) {
    if (response.ok) return Response.json({ notice: "已确认入选，商品已提交采集并将进入共享商品库。" });
    const detail = ((await response.json().catch(() => undefined)) as { detail?: unknown } | undefined)?.detail;
    return Response.json(
      { error: typeof detail === "string" ? detail : "选品服务暂时无法完成这项操作。" },
      { status: response.status },
    );
  }
  return selectionRedirect(request.url, response, "已确认入选，商品已提交采集并将进入共享商品库。", "/selection");
}

export async function selectionRedirect(
  requestUrl: string,
  response: Response,
  notice: string,
  pathname: string,
) {
  const url = new URL(pathname, requestUrl);
  if (response.ok) {
    url.searchParams.set("notice", notice);
  } else {
    const body = await response.json().catch(() => undefined) as { detail?: unknown } | undefined;
    url.searchParams.set("error", typeof body?.detail === "string" ? body.detail : "选品服务暂时无法完成这项操作。");
  }
  return Response.redirect(url, 303);
}
