import { selectionServiceFetch } from "@/lib/selection-service-client";

export const runtime = "nodejs";

async function proxyPricingPlans(
  request: Request,
  { params }: { params: Promise<{ selectionId: string; forwarderId: string }> },
) {
  const { selectionId, forwarderId } = await params;
  const response = await selectionServiceFetch(
    `/v1/product-selections/${encodeURIComponent(selectionId)}/pricing-plans/${encodeURIComponent(forwarderId)}`,
    request.method === "POST"
      ? { method: "POST", headers: { "content-type": "application/json" }, body: await request.text() }
      : { method: "GET" },
  );
  return new Response(response.body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}

export { proxyPricingPlans as GET, proxyPricingPlans as POST };
