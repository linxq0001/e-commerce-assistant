import { randomUUID } from "node:crypto";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";

export async function POST(request: Request) {
  const destination = new URL(request.url).searchParams.get("returnTo") === "/stores" ? "/stores" : "/publishing";
  const form = await request.formData();
  if (form.get("platform") !== "shein-us-marketplace") {
    return Response.redirect(new URL(`${destination}?error=目前仅支持添加%20SHEIN%20店铺。`, request.url), 303);
  }
  const platformStoreId = String(form.get("platformStoreId") ?? "").trim();
  const proxyUrl = String(form.get("proxyUrl") ?? "").trim();
  if (!platformStoreId) {
    return Response.redirect(new URL(`${destination}?error=请填写%20SHEIN%20店铺唯一%20ID。`, request.url), 303);
  }
  const response = await publishingServiceFetch("/v1/target-stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
    body: JSON.stringify({
      name: form.get("name"),
      platform: "shein-us-marketplace",
      platformStoreId,
      proxyUrl,
    }),
  });
  if (!response.ok) return publishingActionRedirect(request.url, response, "SHEIN 店铺已添加", destination);
  const { storeId } = await response.json() as { storeId: string };
  const connected = await publishingServiceFetch(
    `/v1/target-stores/${encodeURIComponent(storeId)}/connect`,
    { method: "POST" },
  );
  return publishingActionRedirect(request.url, connected, "SHEIN 店铺已添加并完成登录校验", destination);
}
