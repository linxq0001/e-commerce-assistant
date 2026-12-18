import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingServiceUnavailable } from "@/lib/publishing-route-response";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ draftId: string; candidateId: string }> },
) {
  const { draftId, candidateId } = await params;
  try {
    const response = await publishingServiceFetch(
      `/v1/platform-drafts/${encodeURIComponent(draftId)}/ai-images/${encodeURIComponent(candidateId)}`,
    );
    return new Response(response.body, {
      status: response.status,
      headers: {
        "content-type": response.headers.get("content-type") ?? "application/octet-stream",
        "cache-control": "private, max-age=3600",
      },
    });
  } catch {
    return publishingServiceUnavailable();
  }
}
