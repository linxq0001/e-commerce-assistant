import { proxySelectionResponse } from "@/lib/auto-selection-service-client";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  const { runId } = await params;
  const body = await request.text().catch(() => "{}");
  return proxySelectionResponse(`/v1/auto-selection/runs/${encodeURIComponent(runId)}/sources/retry`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body || "{}",
  });
}
