import { collectionServiceFetch } from "@/lib/collection-service-client";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ sourceProductId: string }> },
) {
  const { sourceProductId } = await context.params;
  const assetRef = new URL(request.url).searchParams.get("ref") ?? "";
  const response = await collectionServiceFetch(
    `/v1/shared-products/${encodeURIComponent(sourceProductId)}/assets?ref=${encodeURIComponent(assetRef)}`,
  );
  return new Response(response.body, {
    status: response.status,
    headers: {
      "content-type": response.headers.get("content-type") ?? "application/octet-stream",
      "cache-control": "private, max-age=3600",
    },
  });
}
