import { selectionServiceFetch } from "@/lib/selection-service-client";
import { loadSelectionProductImages } from "@/lib/collection-service-client";
import { selectionRedirect } from "@/app/api/collection/product-selections/route";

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
  const response = await selectionServiceFetch(
    `/v1/product-selections/${encodeURIComponent(selectionId)}/collection`,
    { method: "POST" },
  );
  if (request.headers.get("accept")?.includes("application/json")) return response;
  return selectionRedirect(request.url, response, "供货商品已加入采集队列。", "/selection");
}
