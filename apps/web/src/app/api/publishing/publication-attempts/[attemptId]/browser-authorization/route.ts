import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(request: Request, context: { params: Promise<{ attemptId: string }> }) {
  const { attemptId } = await context.params;
  const form = await request.formData();
  const response = await publishingServiceFetch(`/v1/publication-attempts/${encodeURIComponent(attemptId)}/browser-authorization`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ challengeId: form.get("challengeId"), confirmed: true }),
  });
  return publishingActionRedirect(request.url, response, "上传授权已确认，将使用同一 challenge 重试");
}
