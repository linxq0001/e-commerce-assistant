import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { redirect } from "next/navigation";

export async function POST(request: Request) {
  const form = await request.formData();
  if (String(form.get("action") ?? "start") === "cancel") {
    const response = await publishingServiceFetch("/v1/category-collections/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const body = await response.json().catch(() => ({})) as { cancelled?: number; detail?: string };
    if (!response.ok) {
      redirect(`/settings?error=${encodeURIComponent(body.detail ?? "暂停采集请求被发布服务拒绝。")}`);
    }
    redirect(`/settings?success=已暂停排队中的 ${body.cancelled ?? 0} 个末级类目，已写入本地库的字段方案保留。`);
  }

  const storeId = String(form.get("storeId") ?? "").trim();
  const category = String(form.get("category") ?? "").trim();
  const refresh = form.get("refresh") !== null;
  if (!/^[0-9a-f-]{36}$/i.test(storeId)) {
    redirect("/settings?error=请选择用于读取类目字段的店铺。");
  }
  if (category.length > 120) {
    redirect("/settings?error=类目名称或 ID 过长，请填写平台类目名称或类目 ID。");
  }
  const response = await publishingServiceFetch("/v1/category-collections", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ storeId, refresh, ...(category ? { category } : {}) }),
  });
  const body = await response.json().catch(() => ({})) as {
    detail?: string; queuedCount?: number; leafCount?: number; collectedCount?: number;
    catalog?: { categoryCount?: number };
  };
  if (!response.ok) {
    redirect(`/settings?error=${encodeURIComponent(body.detail ?? "发布服务未接受本次采集请求。")}`);
  }
  redirect(`/settings?success=${encodeURIComponent(
    `类目树已同步 ${body.catalog?.categoryCount ?? 0} 个节点；本次覆盖 ${body.leafCount ?? 0} 个末级类目，`
    + `其中 ${body.queuedCount ?? 0} 个排队读取字段方案（已有本地方案的 ${body.collectedCount ?? 0} 个跳过），`
    + "每个类目读完后立即写入本地库。",
  )}`);
}
