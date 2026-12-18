import { NextResponse } from "next/server";
import { collectionServiceFetch } from "@/lib/collection-service-client";
import { collectionActionRedirect } from "@/lib/collection-route-response";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ platform: string }> },
) {
  const { platform } = await context.params;
  const wantsJson =
    request.headers.get("accept")?.includes("application/json") ||
    request.headers.get("content-type")?.includes("application/json");
  const rawBody = wantsJson ? await request.text().catch(() => "") : "";
  const response = await collectionServiceFetch(
    `/v1/collection-connections/${encodeURIComponent(platform)}`,
    {
      method: "POST",
      ...(rawBody
        ? {
            headers: { "content-type": "application/json" },
            body: rawBody,
          }
        : {}),
    },
  );
  if (wantsJson) {
    const body = await response.json().catch(() => ({}));
    return NextResponse.json(body, { status: response.status });
  }
  return collectionActionRedirect(request.url, response);
}
