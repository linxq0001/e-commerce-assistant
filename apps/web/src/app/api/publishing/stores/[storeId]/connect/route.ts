import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";
import {
  storeConnectionProblemLabel,
  storeManagementProblemLabel,
} from "@/components/publishing-ui-labels";

export async function POST(request: Request, context: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await context.params;
  const response = await publishingServiceFetch(
    `/v1/target-stores/${encodeURIComponent(storeId)}/connect`,
    { method: "POST" },
  );
  const destination = new URL(request.url).searchParams.get("returnTo") === "/stores" ? "/stores" : "/publishing";
  if (destination === "/stores") {
    let alreadyConnected = response.status === 200;
    if (response.status === 202) {
      try {
        const body = await response.clone().json() as { status?: string; recovery?: { status?: string } };
        if (body.status === "connected" || body.recovery?.status === "connected") {
          alreadyConnected = true;
        }
      } catch {
        // Ignore non-JSON body and fall back to waiting message.
      }
    }
    const successText = alreadyConnected
      ? "店铺登录态已验证通过"
      : "已打开店铺窗口并开始等待登录，验证成功后本页状态会自动更新";
    return publishingActionRedirect(
      request.url,
      response,
      successText,
      destination,
      (problem) => storeManagementProblemLabel(problem, { fromStoresPage: true }),
    );
  }
  return publishingActionRedirect(
    request.url, response, "已开始等待店铺登录，登录成功后会自动继续", destination,
    storeConnectionProblemLabel,
  );
}
