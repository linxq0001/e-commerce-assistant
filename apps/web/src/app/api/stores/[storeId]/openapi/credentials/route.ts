import { sheinOpenApiServiceFetch } from "@/lib/store-service-client";

export const dynamic = "force-dynamic";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ storeId: string }> },
) {
  const { storeId } = await context.params;
  try {
    const response = await sheinOpenApiServiceFetch(
      `/v1/stores/${encodeURIComponent(storeId)}/openapi/credentials`,
      { method: "DELETE" },
    );
    const payload = await response.json().catch(() => ({}));
    return Response.json(payload, { status: response.status });
  } catch {
    return Response.json(
      { code: "store_service_unavailable", detail: "无法连接 store-service，请确认服务已启动。" },
      { status: 502 },
    );
  }
}
