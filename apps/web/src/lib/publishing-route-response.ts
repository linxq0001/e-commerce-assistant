export async function publishingActionRedirect(
  requestUrl: string,
  response: Response,
  success: string,
): Promise<Response> {
  const url = new URL("/publishing", requestUrl);
  if (response.ok) {
    url.searchParams.set("success", success);
  } else {
    let detail = "发布服务未能完成操作。";
    try {
      const body = await response.json() as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      // Keep a safe generic message when the service did not return problem details.
    }
    url.searchParams.set("error", detail);
  }
  return Response.redirect(url, 303);
}
