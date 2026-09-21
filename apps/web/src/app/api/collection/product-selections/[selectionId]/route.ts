import { selectionServiceFetch } from "@/lib/selection-service-client";

export const runtime = "nodejs";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ selectionId: string }> },
) {
  const { selectionId } = await params;
  const body = await request.json().catch(() => undefined);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json(
      { detail: "请填写有效的供货价和重量。" },
      { status: 400 },
    );
  }
  const response = await selectionServiceFetch(
    `/v1/product-selections/${encodeURIComponent(selectionId)}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  return new Response(response.body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}
