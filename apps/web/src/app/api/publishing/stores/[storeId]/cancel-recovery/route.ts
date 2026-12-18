import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { storeManagementProblemLabel } from "@/components/publishing-ui-labels";
import { storeServiceFetch } from "@/lib/store-service-client";

export async function POST(request: Request, context: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await context.params;
  const response = await storeServiceFetch(
    `/v1/stores/${encodeURIComponent(storeId)}/connection-recovery`,
    { method: "DELETE" },
  );
  return publishingActionRedirect(
    request.url,
    response,
    "已取消等待店铺登录",
    "/stores",
    (problem) => storeManagementProblemLabel(problem, { fromStoresPage: true }),
  );
}
