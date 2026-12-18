import { NextResponse } from "next/server";
import { logisticsServiceFetch } from "@/lib/logistics-service-client";

export async function POST(
  request: Request,
  context: { params: Promise<{ runId: string }> },
) {
  const { runId } = await context.params;
  try {
    const body = await request.text();
    const response = await logisticsServiceFetch(
      `/v1/sync-runs/${encodeURIComponent(runId)}/retry`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        ...(body ? { body } : {}),
      },
    );
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return NextResponse.json({ detail: "无法重试失败节点，请检查采购物流服务是否已启动。" }, { status: 503 });
  }
}
