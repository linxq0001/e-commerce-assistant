import { selectionServiceFetch } from "@/lib/selection-service-client";
import { selectionRedirect } from "@/app/api/collection/product-selections/route";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ selectionId: string }> },
) {
  const { selectionId } = await params;
  const form = await request.formData();
  const platform = String(form.get("platform") ?? "").trim();
  const response = await selectionServiceFetch(
    `/v1/product-selections/${encodeURIComponent(selectionId)}/publish`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ platform }),
    },
  );
  return selectionRedirect(request.url, response, "已提交草稿生成流程：采集完成后将自动生成发布草稿。", "/selections");
}
