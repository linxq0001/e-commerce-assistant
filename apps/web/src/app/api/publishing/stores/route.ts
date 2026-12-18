import { randomUUID } from "node:crypto";
import { storeManagementProblemLabel } from "@/components/publishing-ui-labels";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";

async function readProblem(response: Response): Promise<{ code?: string; detail?: string }> {
  try {
    const body = await response.json() as { code?: unknown; detail?: unknown };
    return {
      ...(typeof body.code === "string" ? { code: body.code } : {}),
      ...(typeof body.detail === "string" ? { detail: body.detail } : {}),
    };
  } catch {
    return {};
  }
}

export async function POST(request: Request) {
  const destination = new URL(request.url).searchParams.get("returnTo") === "/stores" ? "/stores" : "/publishing";
  const fromStoresPage = destination === "/stores";
  const form = await request.formData();
  if (form.get("platform") !== "shein-us-marketplace") {
    return Response.redirect(new URL(`${destination}?error=目前仅支持添加%20SHEIN%20店铺。`, request.url), 303);
  }
  const platformStoreId = String(form.get("platformStoreId") ?? "").trim();
  const proxyUrl = String(form.get("proxyUrl") ?? "").trim();
  const externalStoreId = String(form.get("externalStoreId") ?? "").trim();
  const activeProvider = String(form.get("activeProvider") ?? "").trim();
  if (!platformStoreId) {
    return Response.redirect(new URL(`${destination}?error=请填写%20SHEIN%20店铺唯一%20ID。`, request.url), 303);
  }
  if (activeProvider === "cloak" && !proxyUrl) {
    return Response.redirect(new URL(`${destination}?error=当前为%20CloakBrowser%20模式，请填写固定美国住宅代理。`, request.url), 303);
  }
  const response = await publishingServiceFetch("/v1/target-stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
    body: JSON.stringify({
      name: form.get("name"),
      platform: "shein-us-marketplace",
      platformStoreId,
      proxyUrl,
    }),
  });
  if (!response.ok) {
    return publishingActionRedirect(
      request.url,
      response,
      "SHEIN 店铺已添加",
      destination,
      (problem) => storeManagementProblemLabel(problem, { fromStoresPage }),
    );
  }
  const { storeId } = await response.json() as { storeId: string };

  if (externalStoreId) {
    const { storeServiceFetch } = await import("@/lib/store-service-client");
    const bound = await storeServiceFetch(
      `/v1/stores/${encodeURIComponent(storeId)}/browser-bindings/ziniao`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ externalStoreId }),
      },
    );
    if (!bound.ok) {
      const problem = await readProblem(bound);
      const url = new URL(destination, request.url);
      url.searchParams.set("success", "SHEIN 店铺已添加");
      url.searchParams.set("error", `紫鸟绑定未完成：${storeManagementProblemLabel(problem, { fromStoresPage })}`);
      return Response.redirect(url, 303);
    }
  }

  // 紫鸟模式下如果尚未选择外部店铺，先保存店铺并引导绑定，避免立即触发必败的未绑定连接。
  if (activeProvider === "ziniao" && !externalStoreId) {
    const url = new URL(destination, request.url);
    url.searchParams.set("success", "SHEIN 店铺已添加，请在店铺卡片中绑定紫鸟店铺后再点击「连接 / 登录」。");
    return Response.redirect(url, 303);
  }

  const connected = await publishingServiceFetch(
    `/v1/target-stores/${encodeURIComponent(storeId)}/connect`,
    { method: "POST" },
  );
  if (!connected.ok) {
    const problem = await readProblem(connected);
    const url = new URL(destination, request.url);
    url.searchParams.set("success", "SHEIN 店铺已添加");
    url.searchParams.set("error", storeManagementProblemLabel(problem, { fromStoresPage }));
    return Response.redirect(url, 303);
  }
  const successMessage = connected.status === 202
    ? "SHEIN 店铺已添加，请在打开的专属窗口完成登录，验证成功后状态会自动更新"
    : "SHEIN 店铺已添加并完成登录验证";
  return publishingActionRedirect(
    request.url,
    connected,
    successMessage,
    destination,
    (problem) => storeManagementProblemLabel(problem, { fromStoresPage }),
  );
}
