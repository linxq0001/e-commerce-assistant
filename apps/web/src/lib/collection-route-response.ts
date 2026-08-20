import { NextResponse } from "next/server";

export async function collectionActionRedirect(
  requestUrl: string,
  response: Response,
): Promise<NextResponse> {
  const url = new URL("/collection", requestUrl);
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as
      | { detail?: unknown }
      | undefined;
    url.searchParams.set(
      "error",
      typeof body?.detail === "string" ? body.detail : "采集服务暂时无法完成这项操作。",
    );
  }
  return NextResponse.redirect(url, 303);
}
