import { collectionServiceFetch } from "@/lib/collection-service-client";
import { collectionActionRedirect } from "@/lib/collection-route-response";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ itemId: string }> },
) {
  const { itemId } = await context.params;
  const formData = await request.formData();
  const response = await collectionServiceFetch(
    `/v1/collection-items/${encodeURIComponent(itemId)}/standard-category`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        standardCategoryId: formData.get("standardCategoryId"),
      }),
    },
  );
  return collectionActionRedirect(request.url, response);
}
