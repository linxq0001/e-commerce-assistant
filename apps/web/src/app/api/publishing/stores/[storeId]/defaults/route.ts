import { storeManagementProblemLabel } from "@/components/publishing-ui-labels";
import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ storeId: string }> },
) {
  const { storeId } = await params;
  const form = await request.formData();
  const defaults = Object.fromEntries([
    "shipFrom", "warehouse", "currency", "logisticsTemplate", "serviceTemplate",
  ].map((key) => [key, String(form.get(key) ?? "")]));
  const response = await publishingServiceFetch(
    `/v1/target-stores/${encodeURIComponent(storeId)}/defaults`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(defaults),
    },
  );
  const returnTo = new URL(request.url).searchParams.get("returnTo") === "/stores" ? "/stores" : "/publishing";
  return publishingActionRedirect(
    request.url,
    response,
    "店铺默认值已保存",
    returnTo,
    (problem) => storeManagementProblemLabel(problem, { fromStoresPage: returnTo === "/stores" }),
  );
}
