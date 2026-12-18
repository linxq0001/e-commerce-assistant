import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

export async function POST(request: Request) {
  const body = await request.text();
  try {
    return await publishingProxy(await publishingServiceFetch(
      "/v1/platform-drafts/batch-confirm-copy",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body || "{}",
      },
    ));
  } catch {
    return publishingServiceUnavailable();
  }
}
