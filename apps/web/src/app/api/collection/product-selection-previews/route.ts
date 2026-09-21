import { selectionServiceFetch } from "@/lib/selection-service-client";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const response = await selectionServiceFetch("/v1/product-selection-previews", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: await request.text(),
  });
  return new Response(await response.text(), {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}
