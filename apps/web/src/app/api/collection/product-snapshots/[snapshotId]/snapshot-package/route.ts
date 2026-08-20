import { collectionServiceFetch } from "@/lib/collection-service-client";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ snapshotId: string }> },
) {
  const { snapshotId } = await context.params;
  const response = await collectionServiceFetch(
    `/v1/product-snapshots/${encodeURIComponent(snapshotId)}/snapshot-package`,
  );
  return new Response(response.body, {
    status: response.status,
    headers: {
      "content-type": response.headers.get("content-type") ?? "application/zip",
      "content-disposition": response.headers.get("content-disposition") ?? "attachment; filename=product-snapshot.zip",
    },
  });
}
