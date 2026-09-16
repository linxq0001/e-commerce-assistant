import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

export async function GET(request: Request) {
  try {
    const query = new URL(request.url).search;
    return await publishingProxy(await publishingServiceFetch(`/v1/publication-history/eligibility${query}`));
  } catch {
    return publishingServiceUnavailable();
  }
}
