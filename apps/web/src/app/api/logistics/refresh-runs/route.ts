import { NextResponse } from "next/server";
import { logisticsServiceFetch } from "@/lib/logistics-service-client";

export async function POST() {
  try {
    const response = await logisticsServiceFetch("/v1/refresh-runs", { method: "POST" });
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return NextResponse.json({ detail: "采购物流服务暂时不可用。" }, { status: 503 });
  }
}
