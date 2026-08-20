import { randomUUID } from "node:crypto";
import { collectionServiceFetch } from "@/lib/collection-service-client";
import { collectionActionRedirect } from "@/lib/collection-route-response";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const formData = await request.formData();
  const urls = String(formData.get("urls") ?? "").split(/\r?\n/).map((url) => url.trim()).filter(Boolean);
  const listUrl = String(formData.get("listUrl") ?? "").trim();
  const body = listUrl ? { listUrl } : { urls };
  const response = await collectionServiceFetch("/v1/collection-batches", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify(body),
  });
  return collectionActionRedirect(request.url, response);
}
