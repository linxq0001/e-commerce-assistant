export async function forwarderActionRedirect(
  requestUrl: string,
  response: Response,
  success: string,
): Promise<Response> {
  const url = new URL("/forwarders", requestUrl);
  if (response.ok) {
    url.searchParams.set("notice", success);
  } else {
    const body = (await response.json().catch(() => undefined)) as
      | { detail?: unknown }
      | undefined;
    url.searchParams.set(
      "error",
      typeof body?.detail === "string" ? body.detail : "选品服务暂时无法完成这项操作。",
    );
  }
  return Response.redirect(url, 303);
}

export function forwarderFormValues(formData: FormData) {
  return {
    name: String(formData.get("name") ?? "").trim(),
    internationalFreightCnyPerKg: Number(formData.get("internationalFreightCnyPerKg")),
    packingFeeCny: Number(formData.get("packingFeeCny") ?? 0),
    operationFeeCny: Number(formData.get("operationFeeCny") ?? 0),
    lastMileFeeCny: Number(formData.get("lastMileFeeCny") ?? 0),
  };
}

export async function selectionRedirect(
  requestUrl: string,
  response: Response,
  notice: string,
  pathname: string,
) {
  const url = new URL(pathname, requestUrl);
  if (response.ok) {
    url.searchParams.set("notice", notice);
  } else {
    const body = await response.json().catch(() => undefined) as { detail?: unknown } | undefined;
    url.searchParams.set("error", typeof body?.detail === "string" ? body.detail : "选品服务暂时无法完成这项操作。");
  }
  return new Response(null, {
    status: 303,
    headers: { location: `${url.pathname}${url.search}` },
  });
}
