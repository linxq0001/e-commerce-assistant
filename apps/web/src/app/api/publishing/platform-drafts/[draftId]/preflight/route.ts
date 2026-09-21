import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(request: Request, { params }: { params: Promise<{ draftId: string }> }) {
  const body = await request.json().catch(() => null) as { storeIds?: unknown } | null;
  if (!Array.isArray(body?.storeIds) || !body.storeIds.length) {
    return Response.json({ code: "invalid_request", detail: "请至少选择一家店铺。" }, { status: 400 });
  }
  const { draftId } = await params;
  const response = await publishingServiceFetch(`/v1/platform-drafts/${encodeURIComponent(draftId)}/preflight`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ storeIds: body.storeIds }),
  });
  return new Response(response.body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}
