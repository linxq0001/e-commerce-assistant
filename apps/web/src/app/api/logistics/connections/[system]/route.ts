import { NextResponse } from "next/server";
import { logisticsServiceFetch } from "@/lib/logistics-service-client";

export async function POST(
  _request: Request,
  context: { params: Promise<{ system: string }> },
) {
  const { system } = await context.params;
  if (system !== "miaoshou" && system !== "shopmell") {
    return NextResponse.json({ detail: "不支持该物流系统。" }, { status: 404 });
  }
  try {
    const response = await logisticsServiceFetch(`/v1/connections/${system}`, { method: "POST" });
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return NextResponse.json({ detail: "采购物流服务暂时不可用。" }, { status: 503 });
  }
}
