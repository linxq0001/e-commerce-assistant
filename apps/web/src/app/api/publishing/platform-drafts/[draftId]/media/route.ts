import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ draftId: string }> },
) {
  const { draftId } = await params;
  const form = await request.formData();
  const file = form.get("file") ?? form.get("media");
  const colorValueId = String(form.get("colorValueId") ?? "").trim();
  if (!(file instanceof File) || file.size === 0) {
    return Response.json({ code: "invalid_request", detail: "请选择要上传的详情图片。" }, { status: 400 });
  }
  if (!colorValueId) {
    return Response.json({ code: "invalid_request", detail: "请选择上传所属的颜色规格。" }, { status: 400 });
  }
  try {
    const response = await publishingServiceFetch(
      `/v1/platform-drafts/${encodeURIComponent(draftId)}/media?colorValueId=${encodeURIComponent(colorValueId)}`,
      {
        method: "POST",
        headers: { "content-type": file.type || "application/octet-stream" },
        body: new Uint8Array(await file.arrayBuffer()),
      },
    );
    if (!response.ok) return await publishingProxy(response);
    const body = await response.json() as {
      draft?: unknown;
      media?: { sourceResourceId?: string; [key: string]: unknown };
    };
    const sourceResourceId = body.media?.sourceResourceId ?? "";
    return Response.json({
      ...body,
      media: {
        ...body.media,
        ...(sourceResourceId
          ? {
              src: `/api/publishing/platform-drafts/${encodeURIComponent(draftId)}/media/${encodeURIComponent(sourceResourceId)}`,
            }
          : {}),
      },
    }, { status: response.status });
  } catch {
    return publishingServiceUnavailable();
  }
}
