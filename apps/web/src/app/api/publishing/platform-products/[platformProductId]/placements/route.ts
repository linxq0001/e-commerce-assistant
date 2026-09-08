import { randomUUID } from "node:crypto";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";

export async function POST(request: Request, { params }: { params: Promise<{ platformProductId: string }> }) {
  const form = await request.formData();
  const { platformProductId } = await params;
  const categoryId = String(form.get("categoryId") ?? "");
  const response = await publishingServiceFetch(`/v1/platform-products/${encodeURIComponent(platformProductId)}/placements`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
    body: JSON.stringify({ storeId: String(form.get("storeId") ?? ""), ...(categoryId ? { categoryId } : {}) }),
  });
  if (!response.ok) return publishingActionRedirect(request.url, response, "派发店铺草稿失败");
  return Response.redirect(new URL("/publishing/platform-products?success=已派发到店铺草稿箱", request.url), 303);
}
