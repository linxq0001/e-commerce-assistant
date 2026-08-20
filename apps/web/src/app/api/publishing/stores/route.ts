import { randomUUID } from "node:crypto";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";

export async function POST(request: Request) {
  const form = await request.formData();
  const response = await publishingServiceFetch("/v1/target-stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
    body: JSON.stringify({ name: form.get("name"), platform: form.get("platform") }),
  });
  return publishingActionRedirect(request.url, response, "店铺已创建");
}
