import { NextResponse, type NextRequest } from "next/server";
import { selectionServiceFetch } from "@/lib/selection-service-client";

async function proxyRadar(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  const subPath = path.map((segment) => encodeURIComponent(segment)).join("/");
  const search = request.nextUrl.search;
  const targetPath = `/v2/radar/${subPath}${search}`;

  const hasBody = !["GET", "HEAD"].includes(request.method.toUpperCase());
  const bodyText = hasBody ? await request.text() : undefined;

  try {
    const init: RequestInit = { method: request.method };
    if (hasBody) {
      init.headers = { "content-type": "application/json" };
      if (bodyText !== undefined) init.body = bodyText;
    }
    const upstream = await selectionServiceFetch(targetPath, init);
    const text = await upstream.text();
    return new NextResponse(text, {
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        code: "selection_service_unavailable",
        detail: error instanceof Error ? error.message : "选品服务暂不可用。",
      },
      { status: 502 },
    );
  }
}

export const GET = proxyRadar;
export const POST = proxyRadar;
export const PUT = proxyRadar;
export const PATCH = proxyRadar;
export const DELETE = proxyRadar;
