import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";

export async function POST(request: Request, context: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await context.params;
  const response = await publishingServiceFetch(
    `/v1/target-stores/${encodeURIComponent(storeId)}/connect`,
    { method: "POST" },
  );
  return publishingActionRedirect(request.url, response, "店铺连接已更新");
}
