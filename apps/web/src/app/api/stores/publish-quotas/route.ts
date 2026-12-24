import { sheinOpenApiServiceFetch } from "@/lib/store-service-client";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { search } = new URL(request.url);
  try {
    const response = await sheinOpenApiServiceFetch(
      `/v1/stores/publish-quotas${search}`,
      { method: "GET" },
    );
    const payload = await response.json().catch(() => ({}));
    return Response.json(payload, {
      status: response.status,
      headers: { "cache-control": "no-store" },
    });
  } catch {
    return Response.json(
      { code: "store_service_unavailable", detail: "无法连接 store-service，请确认服务已启动。" },
      { status: 502 },
    );
  }
}
