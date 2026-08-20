import { randomUUID } from "node:crypto";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";

export async function POST(request: Request) {
  const form = await request.formData();
  const response = await publishingServiceFetch("/v1/imports/collection-snapshot", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
    body: JSON.stringify({ snapshotId: form.get("snapshotId") }),
  });
  return publishingActionRedirect(request.url, response, "商品快照已导入");
}
