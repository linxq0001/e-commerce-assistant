import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingServiceUnavailable } from "@/lib/publishing-route-response";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ draftId: string }> },
) {
  const { draftId } = await params;
  const search = new URL(request.url).searchParams;
  const colorValueId = search.get("colorValueId") ?? "";
  const slot = search.get("slot") ?? "";
  try {
    const response = await publishingServiceFetch(
      `/v1/platform-drafts/${encodeURIComponent(draftId)}/generated-media?colorValueId=${encodeURIComponent(colorValueId)}&slot=${encodeURIComponent(slot)}`,
    );
    return new Response(response.body, {
      status: response.status,
      headers: {
        "content-type": response.headers.get("content-type") ?? "application/octet-stream",
        "cache-control": "private, max-age=3600",
      },
    });
  } catch {
    return publishingServiceUnavailable();
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ draftId: string }> },
) {
  const { draftId } = await params;
  let body = "";
  try {
    body = await request.text();
  } catch {
    return Response.json({ code: "invalid_request", detail: "Invalid JSON body." }, { status: 400 });
  }
  try {
    const response = await publishingServiceFetch(
      `/v1/platform-drafts/${encodeURIComponent(draftId)}/generated-media/swatch`,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body,
      },
    );
    return Response.json(await response.json().catch(() => ({})), { status: response.status });
  } catch {
    return publishingServiceUnavailable();
  }
}
