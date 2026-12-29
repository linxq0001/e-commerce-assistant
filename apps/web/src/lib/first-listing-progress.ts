import type { PublicationTaskSummary } from "./publication-console-client";

export const stages = [
  ["awaiting_quote", "待核价", "优先查询议价单，核对全部颜色、尺码和建议价。"],
  ["awaiting_review", "等待商品审核", "查询商品发布审核结果，通过后检查复色条件。"],
  ["checking_recolor", "检查复色条件", "核对美国站待上架状态、编辑权限、SKU 和垫图凭证。条件不满足时每15分钟复查。"],
  ["awaiting_recolor", "待复色", "核对各颜色的上传记录，移除垫图并恢复原图。"],
  ["recolor_review", "复色审核中", "回读各颜色图库，确认复色已生效。"],
  ["pricing", "待改价", "按锁定方案更新各尺码供货价，平台确认后立即进入补库存流程。"],
  ["stock", "写入库存", "核对图库和价格后，写入美东 JFK 仓各尺码库存。"],
  ["ready_to_list", "待上架", "复核图库、价格和库存，确认可上架后提交美国站上架。"],
  ["awaiting_listing_quota", "等待上线额度", "店铺暂无可用上线额度，已切换为每 6 小时自动重试；腾出额度后可随时手动重试上架。"],
  ["listed", "已上架", "平台已确认，首次上架流程已完成。"],
] as const;

const pending: Record<string, readonly [string, string]> = {
  accept_quote: ["等待同意议价回执", "只回读议价单，确认平台已接受。"],
  reject_quote: ["等待拒绝议价回执", "只回读议价单，确认拒绝后结束上新。"],
  recolor: ["复色审核中", "回读各颜色图库，确认复色已生效。"],
  price: ["等待改价确认", "回读各尺码供货价，全部匹配后立即进入补库存流程。"],
  hold_listing: ["等待暂缓上架确认", "确认美国站已暂缓上架后再补库存。"],
  stock: ["等待库存确认", "回读美东 JFK 仓库存，核对全部尺码。"],
  list: ["等待上架确认", "回读美国站各可售颜色的上架状态。"],
};

export function listingProgress(task: Pick<PublicationTaskSummary,
  "listingSchedule" | "status" | "openApi" | "listingStage" | "listingImmediate" | "listingPendingAction" | "listingQuoteCents" | "listingPlanQuoteCents" | "listingReason"
>) {
  if (!task.listingStage || !["platform_processing", "published"].includes(task.status)) return;
  const stage = task.listingStage;
  if (stage === "rejected") return { label: "已拒绝上新", action: "停止复色、改价和补库存。", index: 0 };
  const index = stages.findIndex(([id]) => id === stage);
  const entry = stages[index];
  if (!entry) return;
  if (task.listingSchedule?.paused && stage !== "listed") return { label: "自动流程已暂停", action: entry[1], index };
  if (stage === "stock" && task.listingImmediate === false && task.listingSchedule?.manualRequired && !task.listingReason) {
    return { label: "待手动上架（未写库存）", action: "已完成核价、复色与改价，未写入库存。点击「上架」后将自动写库存并上架。", index };
  }
  if (task.listingSchedule?.manualRequired && (stage !== "ready_to_list" || task.listingReason)) return { label: "待人工处理", action: entry[1], index };
  const waiting = task.listingPendingAction && pending[task.listingPendingAction];
  if (waiting) return { label: waiting[0], action: waiting[1], index };
  if (stage === "awaiting_quote" && !task.listingReason) {
    if (task.listingQuoteCents === undefined) return { label: "等待平台返回议价单", action: entry[2], index };
    if (task.listingPlanQuoteCents !== undefined) {
      const accept = task.listingQuoteCents > task.listingPlanQuoteCents;
      return accept
        ? { label: "待同意议价", action: "复核议价单和锁定报价，确认仍高于锁定报价后同意。", index }
        : { label: "待拒绝议价", action: "复核议价单和锁定报价，确认仍未超过锁定报价后拒绝上新。", index };
    }
  }
  if (stage === "ready_to_list" && !task.openApi) {
    return { label: "待人工上架", action: "核对完成后，由运营在发布记录中确认上架。", index };
  }
  return { label: entry[1], action: entry[2], index };
}

const recheckActions: Record<string, string> = {
  awaiting_quote: "立即查询并核价", awaiting_review: "立即查询审核结果",
  checking_recolor: "立即复核并复色", awaiting_recolor: "立即复核并复色", recolor_review: "立即复核复色结果",
  pricing: "立即复核价格", stock: "立即复核库存", ready_to_list: "立即复核上架结果",
  awaiting_listing_quota: "立即重试上架",
  accept_quote: "立即复核议价结果", reject_quote: "立即复核议价结果", recolor: "立即复核复色结果",
  price: "立即复核价格", hold_listing: "立即复核暂缓上架结果", list: "立即复核上架结果",
};

export function recheckLabel(stage: string, pending?: string) {
  return recheckActions[pending ?? stage] ?? "立即复核并继续";
}
