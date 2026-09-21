import { selectionServiceFetch } from "@/lib/selection-service-client";

export const runtime = "nodejs";

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ selectionId: string }> },
) {
  const { selectionId } = await params;
  const body = await request.json().catch(() => undefined);
  const urls = body && typeof body === "object" && !Array.isArray(body)
    ? (body as { backupSupplierProductUrls?: unknown }).backupSupplierProductUrls
    : undefined;
  if (!Array.isArray(urls) || urls.some((url) => typeof url !== "string")) {
    return Response.json({ detail: "请填写有效的 1688 备用链接。" }, { status: 400 });
  }
  const response = await selectionServiceFetch(
    `/v1/product-selections/${encodeURIComponent(selectionId)}/backup-links`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ backupSupplierProductUrls: urls }),
    },
  );
  return new Response(response.body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}
