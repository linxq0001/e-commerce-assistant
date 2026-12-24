import { seeOtherRedirect } from "@/lib/route-redirect";

export async function collectionActionRedirect(
  requestUrl: string,
  response: Response,
): Promise<Response> {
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
  return seeOtherRedirect(url);
}

export function sharedPoolRedirect(
  requestUrl: string,
  field: "notice" | "error",
  message: string,
  returnSearch = "",
): Response {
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
  return seeOtherRedirect(url);
}

export async function sharedPoolServiceErrorRedirect(
  requestUrl: string,
  response: Response,
  returnSearch: string,
  fallback: string,
): Promise<Response> {
  let detail = fallback;
  try {
    const body = (await response.json()) as { detail?: unknown };
    if (typeof body.detail === "string") detail = body.detail;
  } catch {
    // Preserve a safe generic message for non-JSON service responses.
  }
  return sharedPoolRedirect(requestUrl, "error", detail, returnSearch);
}
