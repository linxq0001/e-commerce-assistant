import { seeOtherRedirect } from "@/lib/route-redirect";

/**
 * 把发布服务的响应原样透给浏览器：状态改写和错误码都由服务端决定，
 * Web 只负责转发，不自行解释发布结果。
 */
export async function publishingProxy(response: Response): Promise<Response> {
  const body = await response.text();
  return new Response(body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}

export function publishingServiceUnavailable(): Response {
  return Response.json({ code: "publishing_service_unavailable", detail: "发布服务暂不可用，请稍后重试。" }, {
    status: 502,
  });
}

export async function publishingActionRedirect(
  requestUrl: string,
  response: Response,
  success: string,
  destination = "/publishing",
  describeError?: (problem: { code?: string; detail?: string }) => string,
): Promise<Response> {
  const url = new URL(destination, requestUrl);
  if (response.ok) {
    url.searchParams.set("success", success);
  } else {
    let detail = "发布服务未能完成操作。";
    try {
      const body = await response.json() as { code?: unknown; detail?: unknown };
      const problem = {
        ...(typeof body.code === "string" ? { code: body.code } : {}),
        ...(typeof body.detail === "string" ? { detail: body.detail } : {}),
      };
      detail = describeError?.(problem) || problem.detail || detail;
    } catch {
      // Keep a safe generic message when the service did not return problem details.
    }
    url.searchParams.set("error", detail);
  }
  return seeOtherRedirect(url);
}
