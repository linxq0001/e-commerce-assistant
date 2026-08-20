import { randomUUID } from "node:crypto";
import { collectionServiceFetch } from "@/lib/collection-service-client";
import { collectionActionRedirect } from "@/lib/collection-route-response";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ sourceProductId: string }> },
) {
  const { sourceProductId } = await context.params;
  const formData = await request.formData();
  const response = await collectionServiceFetch(
    `/v1/shared-products/${encodeURIComponent(sourceProductId)}/corrections`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify({ reason: formData.get("reason") }),
    },
  );
  return collectionActionRedirect(request.url, response);
}
