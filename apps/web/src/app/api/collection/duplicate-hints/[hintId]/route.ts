import { collectionServiceFetch } from "@/lib/collection-service-client";
import { collectionActionRedirect } from "@/lib/collection-route-response";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ hintId: string }> },
) {
  const { hintId } = await context.params;
  const formData = await request.formData();
  const response = await collectionServiceFetch(
    `/v1/duplicate-hints/${encodeURIComponent(hintId)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: formData.get("decision") }),
    },
  );
  return collectionActionRedirect(request.url, response);
}
