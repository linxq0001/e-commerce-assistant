import { selectionServiceFetch } from "@/lib/selection-service-client";
import { forwarderActionRedirect } from "@/lib/selection-route-response";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ forwarderId: string }> },
) {
  const { forwarderId } = await params;
  const response = await selectionServiceFetch("/v1/primary-forwarder", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ forwarderId }),
  });
  return forwarderActionRedirect(request.url, response, "主货代已更新。");
}
