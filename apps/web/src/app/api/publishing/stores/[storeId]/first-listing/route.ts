import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(request: Request, { params }: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await params;
  const form = await request.formData();
  const path = `/v1/stores/${encodeURIComponent(storeId)}/first-listing`;
  const action = form.get("action");
  if (action === "scan") {
    const response = await publishingServiceFetch(`${path}/scan`, { method: "POST" });
    return publishingActionRedirect(request.url, response, "首次上架扫描已完成", "/stores");
  }
  if (action !== "enable" && action !== "disable") return new Response(null, { status: 400 });
  const enabled = action === "enable";
  const response = await publishingServiceFetch(path, {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }),
  });
  return publishingActionRedirect(request.url, response, enabled ? "已启用首次上架流程" : "已暂停首次上架流程", "/stores");
}
