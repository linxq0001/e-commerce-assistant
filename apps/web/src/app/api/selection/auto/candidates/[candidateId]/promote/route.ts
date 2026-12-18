import { proxySelectionResponse } from "@/lib/auto-selection-service-client";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ candidateId: string }> },
) {
  const { candidateId } = await params;
  const body = await request.text();
  return proxySelectionResponse(
    `/v1/auto-selection/candidates/${encodeURIComponent(candidateId)}/promote`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body || "{}",
    },
  );
}
