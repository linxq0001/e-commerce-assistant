import { NextResponse } from "next/server";
import { logisticsServiceFetch } from "@/lib/logistics-service-client";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ exportId: string }> },
) {
  const { exportId } = await context.params;
  try {
    const response = await logisticsServiceFetch(
      `/v1/inbound-exports/${encodeURIComponent(exportId)}`,
      { method: "DELETE" },
    );
    return new NextResponse(response.status === 204 ? null : await response.text(), {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return NextResponse.json({ detail: "无法删除入库单，请检查采购物流服务是否已启动。" }, { status: 503 });
  }
}
