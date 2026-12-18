import { storeManagementProblemLabel } from "@/components/publishing-ui-labels";
import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { storeServiceFetch } from "@/lib/store-service-client";

export async function POST(request: Request, context: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await context.params;
  const form = await request.formData();
  const response = await storeServiceFetch(`/v1/stores/${encodeURIComponent(storeId)}/browser-bindings/ziniao`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ externalStoreId: form.get("externalStoreId") }),
  });
  return publishingActionRedirect(
    request.url,
    response,
    "紫鸟店铺绑定已保存",
    "/stores",
    (problem) => storeManagementProblemLabel(problem, { fromStoresPage: true }),
  );
}
