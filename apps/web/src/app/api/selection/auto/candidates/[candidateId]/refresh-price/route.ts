import { proxySelectionResponse } from "@/lib/auto-selection-service-client";

export const runtime = "nodejs";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ candidateId: string }> },
) {
  const { candidateId } = await params;
  return proxySelectionResponse(`/v1/auto-selection/candidates/${encodeURIComponent(candidateId)}/refresh-price`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
}
