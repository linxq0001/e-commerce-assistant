import { collectionServiceFetch } from "@/lib/collection-service-client";
import { collectionActionRedirect } from "@/lib/collection-route-response";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ itemId: string }> },
) {
  const { itemId } = await context.params;
  const response = await collectionServiceFetch(
    `/v1/collection-items/${encodeURIComponent(itemId)}/cancel`,
    { method: "POST" },
  );
  return collectionActionRedirect(request.url, response);
}
