const nextSteps: Record<string, string> = {
  awaiting_quote: "核对整款报价并同意或拒绝", awaiting_review: "检查复色条件", checking_recolor: "自动复色",
  awaiting_recolor: "提交复色", recolor_review: "自动改价", pricing: "写入库存", stock: "检查美国站上架状态",
  ready_to_list: "确认上架结果", rejected: "流程结束", listed: "流程结束",
};

export function listingSchedule(row: Record<string, unknown>, stage: string, pending: unknown) {
  const enteredAt = String(row.enteredAt ?? row.submittedAt ?? row.createdAt);
  const waitingMinutes = Math.max(0, Math.floor((Date.now() - Date.parse(enteredAt)) / 60000));
  const paused = row.listingEnabled !== 1 || row.controlState === "paused";
  const finished = stage === "listed" || stage === "rejected";
  const manualRequired = row.manualRequired === 1;
  const nextStep = finished ? "流程结束" : paused ? "恢复店铺自动流程" : manualRequired && stage === "ready_to_list" && !pending ? "运营确认上架" : manualRequired ? "人工核对后继续"
    : pending === "accept_quote" ? "查询商品审核结果" : pending === "reject_quote" ? "确认拒绝并结束"
    : pending === "list" ? "确认已上架" : pending === "recolor" ? "自动改价"
    : pending === "hold_listing" ? "写入库存" : nextSteps[stage] ?? "复核平台结果";
  return {
    enteredAt, waitingMinutes: finished ? 0 : waitingMinutes, manualRequired, paused, nextStep,
    timedOut: !finished && !manualRequired && (Boolean(row.alertedAt) || waitingMinutes >= 1440),
    lastCheckedAt: typeof row.lastCheckedAt === "string" ? row.lastCheckedAt : null,
    nextCheckAt: !paused && !finished && !manualRequired && typeof row.nextCheckAt === "string" ? row.nextCheckAt : null,
  };
}
