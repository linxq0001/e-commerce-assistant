import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

const states = new Set(["platform_processing", "result_unknown", "submit_openapi"]);

export async function POST(request: Request, { params }: { params: Promise<{ attemptId: string }> }) {
  const body = await request.json().catch(() => null) as {
    state?: unknown; platformProductId?: unknown; reason?: unknown;
  } | null;
  if (typeof body?.state !== "string" || !states.has(body.state)) {
    return Response.json({ code: "invalid_request", detail: "请选择已提交或结果未知。" }, { status: 400 });
  }
  const { attemptId } = await params;
  try {
    return await publishingProxy(await publishingServiceFetch(
      `/v1/publication-attempts/${encodeURIComponent(attemptId)}/manual-result`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          state: body.state,
          ...(typeof body.platformProductId === "string" && body.platformProductId.trim()
            ? { platformProductId: body.platformProductId.trim() } : {}),
          ...(typeof body.reason === "string" && body.reason.trim() ? { reason: body.reason.trim() } : {}),
        }),
      },
    ));
  } catch {
    return publishingServiceUnavailable();
  }
}
