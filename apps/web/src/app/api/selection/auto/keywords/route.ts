import { proxySelectionResponse } from "@/lib/auto-selection-service-client";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const category = url.searchParams.get("category") ?? "women_shoes";
  return proxySelectionResponse(`/v1/auto-selection/keywords?category=${encodeURIComponent(category)}`);
}
