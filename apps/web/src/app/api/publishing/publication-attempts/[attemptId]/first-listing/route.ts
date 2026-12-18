import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(request: Request, { params }: { params: Promise<{ attemptId: string }> }) {
  const { attemptId } = await params;
  const response = await publishingServiceFetch(
    `/v1/publication-attempts/${encodeURIComponent(attemptId)}/first-listing/list`, { method: "POST" },
  );
  return publishingActionRedirect(request.url, response, "已检查上架结果，请查看商品状态", "/publishing/history");
}
