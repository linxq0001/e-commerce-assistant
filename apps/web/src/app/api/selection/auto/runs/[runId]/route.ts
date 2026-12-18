import { proxySelectionResponse } from "@/lib/auto-selection-service-client";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  const { runId } = await params;
  return proxySelectionResponse(`/v1/auto-selection/runs/${encodeURIComponent(runId)}`);
}
