import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { storeConnectionProblemLabel } from "@/components/publishing-ui-labels";

export async function POST(request: Request, context: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await context.params;
  const response = await publishingServiceFetch(
    `/v1/target-stores/${encodeURIComponent(storeId)}/connect`,
    { method: "POST" },
  );
  const destination = new URL(request.url).searchParams.get("returnTo") === "/stores" ? "/stores" : "/publishing";
  return publishingActionRedirect(
    request.url, response, "已开始等待店铺登录，登录成功后会自动继续", destination,
    storeConnectionProblemLabel,
  );
}
