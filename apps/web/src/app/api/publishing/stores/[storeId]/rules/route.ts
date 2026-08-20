import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";

export async function POST(request: Request, context: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await context.params;
  const form = await request.formData();
  const response = await publishingServiceFetch(
    `/v1/target-stores/${encodeURIComponent(storeId)}/rules`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: form.get("categoryId") }),
    },
  );
  return publishingActionRedirect(request.url, response, "店铺规则已刷新");
}
