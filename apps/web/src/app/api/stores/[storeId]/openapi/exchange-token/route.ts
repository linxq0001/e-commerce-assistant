import { parseSheinCallbackInput } from "@/lib/shein-callback-parser";
import { sheinOpenApiServiceFetch } from "@/lib/store-service-client";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ storeId: string }> },
) {
  const { storeId } = await context.params;
  const body = await request.json().catch(() => ({})) as { tempToken?: unknown; rawInput?: unknown };
  const raw = typeof body.tempToken === "string" && body.tempToken.trim()
    ? body.tempToken.trim()
    : typeof body.rawInput === "string"
      ? body.rawInput.trim()
      : "";
  const parsed = parseSheinCallbackInput(raw);
  if (!parsed?.tempToken) {
    return Response.json(
      { code: "invalid_request", detail: "请粘贴有效的回调链接或 tempToken。" },
      { status: 400 },
    );
  }
  if (parsed.storeId && parsed.storeId !== storeId) {
    return Response.json(
      {
        code: "store_state_mismatch",
        detail: "该回调链接对应的店铺与当前选择的店铺不一致，请确认没有粘贴错店铺的回调结果。",
      },
      { status: 409 },
    );
  }

  try {
    const response = await sheinOpenApiServiceFetch(
      `/v1/stores/${encodeURIComponent(storeId)}/openapi/exchange-token`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tempToken: parsed.tempToken }),
      },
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
