import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function GET(_request: Request, context: { params: Promise<{ attemptId: string }> }) {
  const { attemptId } = await context.params;
  let response: Response;
  try {
    response = await publishingServiceFetch(
      `/v1/publication-attempts/${encodeURIComponent(attemptId)}/browser-authorization-screenshot`,
    );
  } catch {
    return new Response("Unavailable", { status: 503 });
  }
  if (response.status === 404) return new Response("Not found", { status: 404 });
  if (!response.ok) return new Response("Unavailable", { status: 503 });
  return new Response(response.body, {
    status: 200,
    headers: {
      "content-type": response.headers.get("content-type") ?? "image/png",
      "cache-control": "no-store",
    },
  });
}
