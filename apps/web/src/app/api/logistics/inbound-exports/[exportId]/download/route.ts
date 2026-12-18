import { NextResponse } from "next/server";
import { logisticsServiceFetch } from "@/lib/logistics-service-client";

export async function GET(
  _request: Request,
  context: { params: Promise<{ exportId: string }> },
) {
  const { exportId } = await context.params;
  try {
    const response = await logisticsServiceFetch(
      `/v1/inbound-exports/${encodeURIComponent(exportId)}/download`,
      { method: "GET" },
    );
    if (!response.ok) {
      return new NextResponse(await response.text(), {
        status: response.status,
        headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
      });
    }
    const bytes = await response.arrayBuffer();
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "content-type":
          response.headers.get("content-type") ??
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition":
          response.headers.get("content-disposition") ??
          `attachment; filename="shopmell-inbound-${encodeURIComponent(exportId)}.xlsx"`,
      },
    });
  } catch {
    return NextResponse.json({ detail: "无法下载建单 Excel，请检查采购物流服务是否已启动。" }, { status: 503 });
  }
}
