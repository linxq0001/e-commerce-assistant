import { storeManagementProblemLabel } from "@/components/publishing-ui-labels";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";

export async function POST(request: Request, context: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await context.params;
  const response = await publishingServiceFetch(
    `/v1/target-stores/${encodeURIComponent(storeId)}`,
    { method: "DELETE" },
  );
  const destination = new URL(request.url).searchParams.get("returnTo") === "/stores" ? "/stores" : "/publishing";
  return publishingActionRedirect(
    request.url,
    response,
    "店铺已删除",
    destination,
    (problem) => storeManagementProblemLabel(problem, { fromStoresPage: destination === "/stores" }),
  );
}
