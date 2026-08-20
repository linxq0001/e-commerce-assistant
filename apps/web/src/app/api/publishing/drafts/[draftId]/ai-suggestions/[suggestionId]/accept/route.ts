import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ draftId: string; suggestionId: string }> },
) {
  const { draftId, suggestionId } = await params;
  const response = await publishingServiceFetch(
    `/v1/drafts/${encodeURIComponent(draftId)}/ai-suggestions/${encodeURIComponent(suggestionId)}/accept`,
    { method: "POST" },
  );
  return publishingActionRedirect(request.url, response, "AI 建议已接受并保存为新修订");
}
