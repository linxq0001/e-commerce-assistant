import { NextResponse } from "next/server";
import { logisticsServiceFetch } from "@/lib/logistics-service-client";

export async function GET() {
  try {
    const response = await logisticsServiceFetch("/v1/inbound-exports");
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return NextResponse.json({ detail: "采购物流服务暂时不可用。" }, { status: 503 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.text();
    const response = await logisticsServiceFetch("/v1/inbound-exports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return NextResponse.json({ detail: "无法创建手工入库单，请检查采购物流服务是否已启动。" }, { status: 503 });
  }
}
