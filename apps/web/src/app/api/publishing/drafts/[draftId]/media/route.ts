import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { seeOtherRedirect } from "@/lib/route-redirect";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ draftId: string }> },
) {
  const { draftId } = await params;
  const form = await request.formData();
  const media = form.get("media");
  if (!(media instanceof File)) {
    return seeOtherRedirect("/publishing?error=请选择替代图片");
  }
  const response = await publishingServiceFetch(
    `/v1/drafts/${encodeURIComponent(draftId)}/media`,
    {
      method: "POST",
      headers: { "content-type": media.type || "application/octet-stream" },
      body: new Uint8Array(await media.arrayBuffer()),
    },
  );
  return publishingActionRedirect(request.url, response, "替代媒体已保存为新修订");
}
