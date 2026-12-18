import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(request: Request, { params }: { params: Promise<{ draftId: string }> }) {
  const body = await request.json().catch(() => null) as {
    categoryId?: unknown;
    localOnly?: unknown;
    fillWithAi?: unknown;
  } | null;
  if (!body || (body.categoryId !== undefined && typeof body.categoryId !== "string") ||
    (body.localOnly !== undefined && typeof body.localOnly !== "boolean") ||
    (body.fillWithAi !== undefined && typeof body.fillWithAi !== "boolean")) {
    return Response.json({ code: "invalid_request", detail: "请填写末级类目。" }, { status: 400 });
  }
  const { draftId } = await params;
  const response = await publishingServiceFetch(`/v1/platform-drafts/${encodeURIComponent(draftId)}/field-schema`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      categoryId: body.categoryId,
      localOnly: body.localOnly === true,
      ...(body.localOnly === false ? { apiOnly: true } : {}),
      ...(body.fillWithAi === true ? { fillWithAi: true } : {}),
    }),
  });
  return new Response(response.body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}
