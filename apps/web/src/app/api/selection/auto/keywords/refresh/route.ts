import { proxySelectionResponse } from "@/lib/auto-selection-service-client";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = await request.text();
  return proxySelectionResponse("/v1/auto-selection/keywords/refresh", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}
