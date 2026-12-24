import { randomUUID } from "node:crypto";
import { collectionServiceFetch } from "@/lib/collection-service-client";
import { collectionActionRedirect } from "@/lib/collection-route-response";
import { seeOtherRedirect } from "@/lib/route-redirect";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 12));
  const response = await collectionServiceFetch(`/v1/collection-batches?limit=${limit}`);
  return new Response(response.body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}

export async function POST(request: Request) {
  const formData = await request.formData();
  const urls = String(formData.get("urls") ?? "").split(/\r?\n/).map((url) => url.trim()).filter(Boolean);
  const listUrl = String(formData.get("listUrl") ?? "").trim();
  const body = listUrl ? { listUrl } : { urls };
  const idempotencyKey = randomUUID();

  const response = await collectionServiceFetch("/v1/collection-batches", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify(body),
  });
  if (request.headers.get("accept")?.includes("application/json")) {
    return new Response(response.body, {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  }
  if (response.status === 202) {
    const payload = (await response.json().catch(() => undefined)) as { jobId?: string } | undefined;
    const target = new URL("/collection", request.url);
    if (payload?.jobId) {
      target.searchParams.set("queuedJobId", payload.jobId);
    }
    return seeOtherRedirect(target);
  }
  return collectionActionRedirect(request.url, response);
}
