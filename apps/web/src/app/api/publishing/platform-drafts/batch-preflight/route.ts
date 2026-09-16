import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

export async function POST(request: Request) {
  try {
    return await publishingProxy(await publishingServiceFetch("/v1/platform-drafts/batch-preflight", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: await request.text(),
    }));
  } catch {
    return publishingServiceUnavailable();
  }
}
