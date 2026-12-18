import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

export async function POST(_request: Request, { params }: { params: Promise<{ attemptId: string }> }) {
  const { attemptId } = await params;
  try {
    return await publishingProxy(await publishingServiceFetch(
      `/v1/publication-attempts/${encodeURIComponent(attemptId)}/first-listing/recheck`,
      { method: "POST" },
    ));
  } catch {
    return publishingServiceUnavailable();
  }
}
