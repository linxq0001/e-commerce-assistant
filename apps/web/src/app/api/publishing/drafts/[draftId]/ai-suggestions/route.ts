import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ draftId: string }> },
) {
  const { draftId } = await params;
  const form = await request.formData();
  const fields = String(form.get("fields") ?? "")
    .split(",")
    .filter((field) => field === "title" || field === "description");
  const response = await publishingServiceFetch(
    `/v1/drafts/${encodeURIComponent(draftId)}/ai-suggestions`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields }),
    },
  );
  return publishingActionRedirect(request.url, response, "AI 建议已生成，接受前不会修改草稿");
}
