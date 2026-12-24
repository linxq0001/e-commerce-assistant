import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { seeOtherRedirect } from "@/lib/route-redirect";

export async function POST(request: Request) {
  const form = await request.formData();
  const backup = form.get("backup");
  if (!(backup instanceof File)) {
    return seeOtherRedirect("/publishing?error=请选择发布备份+ZIP");
  }
  const response = await publishingServiceFetch("/v1/restores", {
    method: "POST",
    headers: { "content-type": "application/zip" },
    body: new Uint8Array(await backup.arrayBuffer()),
  });
  return publishingActionRedirect(request.url, response, "发布数据已恢复，请重新登录店铺");
}
