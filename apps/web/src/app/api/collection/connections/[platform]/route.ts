import { collectionServiceFetch } from "@/lib/collection-service-client";
import { collectionActionRedirect } from "@/lib/collection-route-response";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ platform: string }> },
) {
  const { platform } = await context.params;
  const response = await collectionServiceFetch(
    `/v1/collection-connections/${encodeURIComponent(platform)}`,
    { method: "POST" },
  );
  return collectionActionRedirect(request.url, response);
}
