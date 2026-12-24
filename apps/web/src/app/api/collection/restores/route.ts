import { collectionServiceFetch } from "@/lib/collection-service-client";
import { collectionActionRedirect } from "@/lib/collection-route-response";
import { seeOtherRedirect } from "@/lib/route-redirect";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const formData = await request.formData();
  const backup = formData.get("backup");
  if (!(backup instanceof File) || backup.size === 0) {
    return collectionActionRedirect(
      request.url,
      new Response(JSON.stringify({ detail: "请选择有效的采集备份 ZIP。" }), {
        status: 400,
        headers: { "content-type": "application/problem+json" },
      }),
    );
  }
  const response = await collectionServiceFetch("/v1/restores", {
    method: "POST",
    headers: { "content-type": "application/zip" },
    body: await backup.arrayBuffer(),
  });
  if (!response.ok) return collectionActionRedirect(request.url, response);
  const url = new URL("/collection", request.url);
  url.searchParams.set("notice", "采集备份已恢复；请重新连接三个来源平台。");
  return seeOtherRedirect(url);
}
