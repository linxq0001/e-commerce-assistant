import { NextResponse } from "next/server";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

export const runtime = "nodejs";

interface AssetRouteContext {
  params: Promise<{ importedProductId: string }>;
}

export async function GET(
  request: Request,
  { params }: AssetRouteContext,
): Promise<Response> {
  const { importedProductId } = await params;
  const assetRef = new URL(request.url).searchParams.get("ref");
  if (!assetRef) {
    return NextResponse.json({ error: "Missing asset reference." }, { status: 400 });
  }

  const response = await publishingServiceFetch(
    `/v1/imported-products/${encodeURIComponent(importedProductId)}/assets?ref=${encodeURIComponent(assetRef)}`,
  );
  if (!response.ok) {
    return new NextResponse(response.body, {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/problem+json" },
    });
  }
  return new NextResponse(response.body, {
    headers: { "content-type": response.headers.get("content-type") ?? "application/octet-stream" },
  });
}
