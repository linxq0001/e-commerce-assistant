import { proxySelectionResponse } from "@/lib/auto-selection-service-client";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const limit = url.searchParams.get("limit") ?? "20";
  return proxySelectionResponse(`/v1/auto-selection/runs?limit=${encodeURIComponent(limit)}`);
}

export async function POST(request: Request) {
  const body = await request.text();
  return proxySelectionResponse("/v1/auto-selection/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}
