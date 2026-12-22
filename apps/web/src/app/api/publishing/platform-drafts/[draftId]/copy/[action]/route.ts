import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

const actions = new Set(["confirm", "regenerate", "adopt-all"]);

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ draftId: string; action: string }> },
) {
  const { draftId, action } = await params;
  if (!actions.has(action)) {
    return Response.json({ code: "invalid_request", detail: "不支持的文案操作。" }, { status: 400 });
  }
  try {
    return await publishingProxy(await publishingServiceFetch(
      `/v1/platform-drafts/${encodeURIComponent(draftId)}/copy/${action}`,
      { method: "POST" },
    ));
  } catch {
    return publishingServiceUnavailable();
  }
}
