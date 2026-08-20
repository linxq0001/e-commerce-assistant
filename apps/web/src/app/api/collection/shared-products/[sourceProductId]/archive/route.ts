import { collectionServiceFetch } from "@/lib/collection-service-client";
import { collectionActionRedirect } from "@/lib/collection-route-response";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ sourceProductId: string }> },
) {
  const { sourceProductId } = await context.params;
  const response = await collectionServiceFetch(
    `/v1/shared-products/${encodeURIComponent(sourceProductId)}/archive`,
    { method: "POST" },
  );
  return collectionActionRedirect(request.url, response);
}
