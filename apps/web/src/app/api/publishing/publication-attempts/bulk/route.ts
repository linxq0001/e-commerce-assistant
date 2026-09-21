import { randomUUID } from "node:crypto";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ detail: "请选择要发布的店铺。" }, { status: 400 });
  }
  const draftIds = (body as { draftIds?: unknown })?.draftIds;
  if (!Array.isArray(draftIds) || !draftIds.length || draftIds.length > 1_000 || draftIds.some((id) => typeof id !== "string" || !id.trim())) {
    return Response.json({ detail: "请选择要发布的店铺。" }, { status: 400 });
  }
  const uniqueDraftIds = [...new Set(draftIds as string[])];
  try {
    const response = await publishingServiceFetch("/v1/publication-attempts/bulk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: uniqueDraftIds.map((draftId) => ({ draftId, idempotencyKey: randomUUID() })) }),
    });
    const responseBody = await response.text();
    return new Response(responseBody, {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return Response.json({ detail: "发布服务暂不可用，请稍后重试。" }, { status: 502 });
  }
}
