import { selectionRedirect } from "@/lib/selection-route-response";
import { selectionServiceFetch } from "@/lib/selection-service-client";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const formData = await request.formData();
  const selectionIds = formData.getAll("selectionId").map(String).filter(Boolean);
  const response = await selectionServiceFetch("/v1/product-selections/bulk-delete", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ selectionIds }),
  });
  return selectionRedirect(request.url, response, "已删除选中的选品记录。", "/selections");
}
