const nextSteps: Record<string, string> = {
  awaiting_quote: "核对整款报价并同意或拒绝", awaiting_review: "检查复色条件", checking_recolor: "自动复色",
  awaiting_recolor: "提交复色", recolor_review: "自动改价", pricing: "写入库存", stock: "检查美国站上架状态",
  ready_to_list: "确认上架结果", awaiting_listing_quota: "等待上线额度（每 6 小时自动重试）",
  rejected: "流程结束", listed: "流程结束",
};

const DEFAULT_FIRST_LISTING_CHECK_INTERVAL_MS = 15 * 60_000;
export const QUOTA_EXHAUSTED_CHECK_INTERVAL_MS = 6 * 60 * 60_000;

/**
 * 计算下一次首次上架巡检时间：
 * - `awaiting_quote`（待核价）采用阶梯退避：前 2 分钟每 30s、2~10 分钟每 2 分钟、之后每 5 分钟，失败时再按指数退避；
 * - 其余阶段维持 15 分钟基础间隔与失败退避。
 */
export function nextFirstListingCheckAt(
  stage: string,
  enteredAt: string | null | undefined,
  now: Date,
  failures = 0,
): string {
  const safeFailures = Math.max(0, Math.trunc(failures));
  if (stage === "awaiting_quote") {
    const enteredMs = enteredAt ? Date.parse(enteredAt) : NaN;
    const elapsedMs = Number.isFinite(enteredMs) ? Math.max(0, now.getTime() - enteredMs) : 0;
    const baseMs = elapsedMs < 2 * 60_000
      ? 30_000
      : elapsedMs < 10 * 60_000
        ? 2 * 60_000
        : 5 * 60_000;
    const intervalMs = safeFailures > 0
      ? Math.min(DEFAULT_FIRST_LISTING_CHECK_INTERVAL_MS, baseMs * 2 ** Math.min(safeFailures, 3))
      : baseMs;
    return new Date(now.getTime() + intervalMs).toISOString();
  }
  if (stage === "awaiting_listing_quota") {
    return new Date(now.getTime() + QUOTA_EXHAUSTED_CHECK_INTERVAL_MS).toISOString();
  }
  const intervalMs = DEFAULT_FIRST_LISTING_CHECK_INTERVAL_MS * (safeFailures > 0 ? 2 ** Math.min(safeFailures, 2) : 1);
  return new Date(now.getTime() + intervalMs).toISOString();
}

export function listingSchedule(row: Record<string, unknown>, stage: string, pending: unknown) {
  const enteredAt = String(row.enteredAt ?? row.submittedAt ?? row.createdAt);
  const waitingMinutes = Math.max(0, Math.floor((Date.now() - Date.parse(enteredAt)) / 60000));
  const paused = row.listingEnabled !== 1 || row.controlState === "paused";
  const finished = stage === "listed" || stage === "rejected";
  const manualRequired = row.manualRequired === 1;
  const stockHold = manualRequired && stage === "stock" && row.immediateListing === 0 && !pending;
  const nextStep = finished ? "流程结束" : paused ? "恢复店铺自动流程"
    : stockHold ? "运营确认写库存并上架"
    : manualRequired && stage === "ready_to_list" && !pending ? "运营确认上架" : manualRequired ? "人工核对后继续"
    : pending === "accept_quote" ? "查询商品审核结果" : pending === "reject_quote" ? "确认拒绝并结束"
    : pending === "list" ? "确认已上架" : pending === "recolor" ? "自动改价"
    : pending === "hold_listing" ? "写入库存" : nextSteps[stage] ?? "复核平台结果";
  return {
    enteredAt, waitingMinutes: finished ? 0 : waitingMinutes, manualRequired, paused, nextStep,
    timedOut: !finished && !manualRequired && stage !== "awaiting_listing_quota"
      && (Boolean(row.alertedAt) || waitingMinutes >= 1440),
    lastCheckedAt: typeof row.lastCheckedAt === "string" ? row.lastCheckedAt : null,
    nextCheckAt: !paused && !finished && typeof row.nextCheckAt === "string" ? row.nextCheckAt : null,
  };
}
