import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ historyId: string }> },
) {
  const { historyId } = await params;
  try {
    return await publishingProxy(await publishingServiceFetch(
      `/v1/publication-history/${encodeURIComponent(historyId)}${new URL(request.url).search}`,
      { method: "DELETE" },
    ));
  } catch {
    return publishingServiceUnavailable();
  }
}
