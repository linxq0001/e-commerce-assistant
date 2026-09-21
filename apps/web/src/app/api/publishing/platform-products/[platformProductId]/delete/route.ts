import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";

export async function POST(request: Request, { params }: { params: Promise<{ platformProductId: string }> }) {
  const { platformProductId } = await params;
  const form = await request.formData();
  const platform = String(form.get("platform") ?? "");
  const response = await publishingServiceFetch(`/v1/platform-products/${encodeURIComponent(platformProductId)}`, {
    method: "DELETE",
  });
  if (request.headers.get("accept")?.includes("application/json")) return response;
  const destination = `/publishing/drafts${platform ? `?platform=${encodeURIComponent(platform)}` : ""}`;
  return publishingActionRedirect(request.url, response, "发布草稿已删除", destination);
}
