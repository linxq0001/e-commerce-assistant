import { selectionServiceFetch } from "@/lib/selection-service-client";
import { loadSelectionProductImages } from "@/lib/collection-service-client";
import { selectionRedirect } from "@/lib/selection-route-response";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ selectionId: string }> },
) {
  const { selectionId } = await params;
  const response = await selectionServiceFetch(`/v1/product-selections/${encodeURIComponent(selectionId)}`);
  if (!response.ok) return response;
  const item = await response.json();
  const images = await loadSelectionProductImages([item.collection?.sourceProductId ?? null]);
  return Response.json({ ...item, image: images[0] ?? null });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ selectionId: string }> },
) {
  const { selectionId } = await params;
  const rawBody = await request.text().catch(() => "");
  const response = await selectionServiceFetch(
    `/v1/product-selections/${encodeURIComponent(selectionId)}/collection`,
    rawBody.trim()
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: rawBody,
        }
      : { method: "POST" },
  );
  if (request.headers.get("accept")?.includes("application/json")) return response;
  return selectionRedirect(request.url, response, "供货商品已加入采集队列。", "/selection");
}
