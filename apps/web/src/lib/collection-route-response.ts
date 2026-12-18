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

export function sharedPoolRedirect(
  requestUrl: string,
  field: "notice" | "error",
  message: string,
  returnSearch = "",
): NextResponse {
  const url = new URL("/shared-products", requestUrl);
  const requested = new URLSearchParams(returnSearch);
  for (const key of [
    "platform",
    "standardCategoryId",
    "selectionStatus",
    "q", "stage",
    "page",
    "limit",
  ] as const) {
    const value = requested.get(key);
    if (value) url.searchParams.set(key, value);
  }
  url.searchParams.set(field, message);
  return NextResponse.redirect(url, 303);
}

export async function sharedPoolServiceErrorRedirect(
  requestUrl: string,
  response: Response,
  returnSearch: string,
  fallback: string,
): Promise<NextResponse> {
  let detail = fallback;
  try {
    const body = (await response.json()) as { detail?: unknown };
    if (typeof body.detail === "string") detail = body.detail;
  } catch {
    // Preserve a safe generic message for non-JSON service responses.
  }
  return sharedPoolRedirect(requestUrl, "error", detail, returnSearch);
}
