import { sheinOpenApiServiceFetch } from "@/lib/store-service-client";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ storeId: string }> },
) {
  const { storeId } = await context.params;
  const incomingUrl = new URL(request.url);
  const redirectUrl = incomingUrl.searchParams.get("redirectUrl")?.trim() ?? "";
  const state = incomingUrl.searchParams.get("state")?.trim();
  if (!redirectUrl) {
    return Response.json(
      { code: "invalid_request", detail: "请填写有效的回调地址（redirectUrl）。" },
      { status: 400 },
    );
  }
  const query = new URLSearchParams({ redirectUrl });
  if (state) query.set("state", state);

  try {
    const response = await sheinOpenApiServiceFetch(
      `/v1/stores/${encodeURIComponent(storeId)}/openapi/authorize-url?${query.toString()}`,
    );
    const body = await response.json().catch(() => ({}));
    return Response.json(body, { status: response.status });
  } catch {
    return Response.json(
      { code: "store_service_unavailable", detail: "无法连接 store-service，请确认服务已启动。" },
      { status: 502 },
    );
  }
}
