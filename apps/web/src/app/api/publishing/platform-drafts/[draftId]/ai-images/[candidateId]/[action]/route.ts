import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

const actions = new Set(["apply", "discard"]);

export async function POST(
  request: Request,
  { params }: { params: Promise<{ draftId: string; candidateId: string; action: string }> },
) {
  const { draftId, candidateId, action } = await params;
  if (!actions.has(action)) {
    return Response.json({ code: "invalid_request", detail: "不支持的 AI 图片操作。" }, { status: 400 });
  }
  const body = await request.text();
  try {
    return await publishingProxy(await publishingServiceFetch(
      `/v1/platform-drafts/${encodeURIComponent(draftId)}/ai-images/${encodeURIComponent(candidateId)}/${action}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body || "{}",
      },
    ));
  } catch {
    return publishingServiceUnavailable();
  }
}
