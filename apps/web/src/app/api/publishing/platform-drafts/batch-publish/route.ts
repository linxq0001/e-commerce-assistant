import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

export async function POST(request: Request) {
  const idempotencyKey = request.headers.get("idempotency-key");
  if (!idempotencyKey) {
    return Response.json(
      { code: "idempotency_key_required", detail: "批量发布缺少幂等标识。" },
      { status: 400 },
    );
  }

  const rawBody = await request.text();
  try {
    return await publishingProxy(await publishingServiceFetch("/v1/platform-drafts/batch-publish", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
      body: rawBody,
    }));
  } catch {
    return publishingServiceUnavailable();
  }
}
