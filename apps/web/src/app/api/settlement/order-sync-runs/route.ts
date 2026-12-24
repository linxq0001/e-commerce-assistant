import { seeOtherRedirect } from "@/lib/route-redirect";
import { triggerOrderSync } from "@/lib/settlement-service-client";

export async function POST(request: Request) {
  const form = await request.formData();
  const storeId = String(form.get("storeId") ?? "").trim();
  const result = storeId
    ? await triggerOrderSync(storeId)
    : { ok: false, detail: "请选择要同步的店铺。" };
  const url = new URL("/orders/official-orders", request.url);
  url.searchParams.set(result.ok ? "notice" : "error", result.detail);
  return seeOtherRedirect(url);
}
