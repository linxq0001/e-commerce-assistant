import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { storeServiceFetch } from "@/lib/store-service-client";

export async function POST(request: Request) {
  const form = await request.formData();
  const response = await storeServiceFetch("/v1/browser-settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ activeProvider: form.get("activeProvider") }),
  });
  return publishingActionRedirect(request.url, response, "浏览器提供方已切换", "/settings");
}
