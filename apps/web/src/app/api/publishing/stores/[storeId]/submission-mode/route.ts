import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

/** 切到自动终点要求运营人员明确勾选确认；服务端还会核对「已完成一次人工发布闭环」。 */
export async function POST(request: Request, { params }: { params: Promise<{ storeId: string }> }) {
  const { storeId } = await params;
  const form = await request.formData();
  const mode = String(form.get("mode") ?? "");
  const response = await publishingServiceFetch(
    `/v1/target-stores/${encodeURIComponent(storeId)}/submission-mode`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode, confirmed: form.get("confirmed") === "on" }),
    },
  );
  return publishingActionRedirect(
    request.url, response, mode === "automatic" ? "已切换为自动提交" : "已切换为人工提交", "/stores",
    (problem) => problem.code === "automatic_endpoint_gate_not_met"
      ? "需要先在这家店完成一次人工提交、进入审核列表并同步为已发布，才能切换为自动提交。"
      : problem.code === "submission_mode_confirmation_required"
        ? "请先勾选确认再切换为自动提交。"
        : problem.detail ?? "",
  );
}
