import { collectionServiceFetch } from "@/lib/collection-service-client";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ sourceProductId: string }> },
) {
  const { sourceProductId } = await context.params;
  const response = await collectionServiceFetch(
    `/v1/shared-products/${encodeURIComponent(sourceProductId)}/snapshot-package`,
  );
  return new Response(response.body, {
    status: response.status,
    headers: {
      "content-type": response.headers.get("content-type") ?? "application/zip",
      "content-disposition": response.headers.get("content-disposition") ?? `attachment; filename="snapshot-${sourceProductId}.zip"`,
    },
  });
}
