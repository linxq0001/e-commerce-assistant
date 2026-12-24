export function seeOtherRedirect(target: URL | string): Response {
  const url = typeof target === "string"
    ? new URL(target, "http://placeholder.local")
    : target;
  return new Response(null, {
    status: 303,
    headers: { location: `${url.pathname}${url.search}${url.hash}` },
  });
}
