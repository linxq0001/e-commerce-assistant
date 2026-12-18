import { proxySelectionResponse } from "@/lib/auto-selection-service-client";

export const runtime = "nodejs";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  const { runId } = await params;
  return proxySelectionResponse(`/v1/auto-selection/runs/${encodeURIComponent(runId)}/resume`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
}
