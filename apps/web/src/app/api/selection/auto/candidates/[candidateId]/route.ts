import { proxySelectionResponse } from "@/lib/auto-selection-service-client";

export const runtime = "nodejs";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ candidateId: string }> },
) {
  const { candidateId } = await params;
  const body = await request.text();
  return proxySelectionResponse(`/v1/auto-selection/candidates/${encodeURIComponent(candidateId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body,
  });
}
