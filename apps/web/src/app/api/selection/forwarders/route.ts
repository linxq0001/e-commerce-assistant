import { selectionServiceFetch } from "@/lib/selection-service-client";
import { forwarderActionRedirect, forwarderFormValues } from "@/lib/selection-route-response";

export const runtime = "nodejs";

export async function GET() {
  const response = await selectionServiceFetch("/v1/forwarders");
  return new Response(await response.text(), {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}

export async function POST(request: Request) {
  const formData = await request.formData();
  const response = await selectionServiceFetch("/v1/forwarders", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(forwarderFormValues(formData)),
  });
  return forwarderActionRedirect(request.url, response, "货代报价已创建。");
}
