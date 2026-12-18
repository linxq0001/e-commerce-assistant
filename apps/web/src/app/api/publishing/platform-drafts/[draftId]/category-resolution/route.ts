import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function POST(request: Request, { params }: { params: Promise<{ draftId: string }> }) {
  const body = await request.json().catch(() => null) as {
    refreshCatalog?: unknown; localOnly?: unknown; rerun?: unknown; force?: unknown;
  } | null;
  const { draftId } = await params;
  const response = await publishingServiceFetch(
    `/v1/platform-drafts/${encodeURIComponent(draftId)}/category-resolution`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        refreshCatalog: body?.refreshCatalog === true,
        localOnly: body?.localOnly === true,
        rerun: body?.rerun === true,
        force: body?.force === true,
      }),
    },
  );
  return new Response(response.body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}
