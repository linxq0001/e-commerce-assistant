import { randomUUID } from "node:crypto";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { seeOtherRedirect } from "@/lib/route-redirect";

export async function POST(request: Request) {
  const form = await request.formData();
  const response = await publishingServiceFetch("/v1/platform-drafts/claims", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
    body: JSON.stringify({
      sourceProductIds: form.getAll("sourceProductId").map(String),
      platform: String(form.get("platform") ?? ""),
    }),
  });
  if (!response.ok) return publishingActionRedirect(request.url, response, "发布草稿认领失败");
  const redirect = new URL("/publishing/drafts", request.url);
  const returnPlatform = String(form.get("returnPlatform") ?? "");
  if (returnPlatform) redirect.searchParams.set("platform", returnPlatform);
  redirect.searchParams.set("success", "商品已领取，发布草稿已生成");
  return seeOtherRedirect(redirect);
}
