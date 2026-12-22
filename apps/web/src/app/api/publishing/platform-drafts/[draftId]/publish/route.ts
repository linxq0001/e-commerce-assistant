import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(request: Request, { params }: { params: Promise<{ draftId: string }> }) {
  const body = await request.json().catch(() => null) as {
    storeIds?: unknown;
    confirmed?: unknown;
    revisionId?: unknown;
    idempotencyKey?: unknown;
  } | null;
  if (!Array.isArray(body?.storeIds) || !body.storeIds.length || body.confirmed !== true ||
    typeof body.revisionId !== "string" || !body.revisionId ||
    typeof body.idempotencyKey !== "string" || !body.idempotencyKey) {
    return Response.json({ code: "invalid_request", detail: "发布请求缺少店铺、确认或幂等标识。" }, { status: 400 });
  }
  const { draftId } = await params;
  const response = await publishingServiceFetch(`/v1/platform-drafts/${encodeURIComponent(draftId)}/publish`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": body.idempotencyKey,
    },
    body: JSON.stringify({ storeIds: body.storeIds, revisionId: body.revisionId, confirmed: true, preflightIfNeeded: true }),
  });
  return new Response(response.body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}
