import { NextResponse } from "next/server";
import { logisticsServiceFetch } from "@/lib/logistics-service-client";

export async function GET() {
  try {
    const response = await logisticsServiceFetch("/v1/settings");
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return NextResponse.json({ detail: "无法读取采购物流服务配置。" }, { status: 503 });
  }
}

export async function PUT(request: Request) {
  try {
    const body = await request.text();
    const response = await logisticsServiceFetch("/v1/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body,
    });
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return NextResponse.json({ detail: "无法保存采购物流服务配置。" }, { status: 503 });
  }
}
