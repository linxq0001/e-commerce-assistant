import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingServiceUnavailable } from "@/lib/publishing-route-response";

async function proxy(request: Request) {
  const params = new URL(request.url).searchParams;
  const draft = params.get("draft");
  params.delete("draft");
  const path = draft ? `/v1/platform-drafts/${encodeURIComponent(draft)}/pad?${params}` : "/v1/pad-library";
  try {
    const result = await publishingServiceFetch(path, request.method === "POST"
      ? { method: "POST", body: await request.text(), headers: { "content-type": "application/json" } }
      : { cache: "no-store" });
    return new Response(result.body, { status: result.status, headers: {
      "content-type": result.headers.get("content-type") ?? "application/json", "cache-control": "no-store",
    } });
  } catch { return publishingServiceUnavailable(); }
}

export { proxy as GET, proxy as POST };
