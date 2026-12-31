export type ProductDailySopTag =
  | "pending"
  | "cold_start"
  | "t7_rescue"
  | "t14_watch"
  | "t14_delist"
  | "potential"
  | "active";

export interface ProductDailySopInput {
  pendingReason?: string;
  daysOnline: number | null;
  units14d: number;
  consecutiveSaleDays: number;
  returnCount14d: number;
  afterSaleRatePct: number;
  estimatedNetProfitCny14d: number | null;
  regularSizeCount: number;
  outOfStockSizes: string[];
  impressions1d: number | null;
  clicks1d: number | null;
  ctr1dPct: number | null;
  addToCart1d: number | null;
  impressions7d: number | null;
  clicks7d: number | null;
  ctr7dPct: number | null;
  addToCart7d: number | null;
}

export interface ProductDailySopDiagnosis {
  tag: ProductDailySopTag;
  label: string;
  subReason: string;
  actionAdvice: string;
  triggeredRedLines: string[];
  sizeStockout: boolean;
}

export function completeTrafficWindow(
  impressions: number | null, clicks: number | null, ctr: number | null, cart: number | null,
): boolean {
  return impressions !== null && clicks !== null && cart !== null && ctr !== null
    && [impressions, clicks, ctr, cart].every((value) => Number.isFinite(value) && value >= 0)
    && (impressions === 0 ? clicks === 0 && ctr === 0 : Math.abs(100 * clicks / impressions - ctr) <= 0.05);
}

/**
 * Evaluates the 14-day fast-test & elimination SOP diagnosis for an online SKC.
 */
export function diagnoseProductDailySop(input: ProductDailySopInput): ProductDailySopDiagnosis {
  const sizeStockout = input.regularSizeCount > 0 && input.outOfStockSizes.length > 0;
  const triggeredRedLines: string[] = [];

  const { impressions7d: impressions, clicks7d: clicks, ctr7dPct: ctrPct, addToCart7d: addToCart } = input;
  const reason = input.pendingReason || (input.daysOnline === null ? "缺少首次上架时间"
    : !completeTrafficWindow(input.impressions1d, input.clicks1d, input.ctr1dPct, input.addToCart1d)
      ? "当日流量缺失或异常" : "");
  if (reason || input.daysOnline === null || impressions === null || clicks === null
    || addToCart === null || !completeTrafficWindow(impressions, clicks, ctrPct, addToCart)) {
    return {
      tag: "pending",
      label: "待核实",
      subReason: reason || "近7天流量缺失或异常",
      actionAdvice: "补齐并核对同日数据后重新判断",
      triggeredRedLines,
      sizeStockout,
    };
  }

  if (
    input.afterSaleRatePct > 25
    && (input.units14d >= 3 || input.returnCount14d >= 2)
  ) {
    triggeredRedLines.push("高退货红线(>25%)");
  }
  if (
    input.units14d > 0
    && input.estimatedNetProfitCny14d !== null
    && input.estimatedNetProfitCny14d < 0
  ) {
    triggeredRedLines.push("负毛利红线(净利<0)");
  }

  if (triggeredRedLines.length > 0) {
    return {
      tag: "t14_delist",
      label: "T+14 建议淘汰",
      subReason: triggeredRedLines.join(" / "),
      actionAdvice: "触发强制红线，立即核查核价/品控或下架止损",
      triggeredRedLines,
      sizeStockout,
    };
  }

  if (input.units14d >= 5 || input.consecutiveSaleDays >= 3) {
    return {
      tag: "potential",
      label: "潜力放大",
      subReason: input.consecutiveSaleDays >= 3 ? "连续3天以上出单" : "近14天销量达标",
      actionAdvice: sizeStockout
        ? "补齐断码主力尺码，加大同款裂变与活动提报"
        : "重点维护库存，复制同款元素/提报活动放大",
      triggeredRedLines,
      sizeStockout,
    };
  }

  if (input.units14d >= 1) {
    return {
      tag: "active",
      label: "常规动销",
      subReason: "近14天持续动销",
      actionAdvice: sizeStockout
        ? "及时补齐断码主力尺码，关注转化提升"
        : "保持稳定供货与日常监控",
      triggeredRedLines,
      sizeStockout,
    };
  }

  if (input.daysOnline >= 14) {
    const meetsWatchException =
      input.daysOnline < 21
      && input.ctr7dPct !== null
      && input.ctr7dPct >= 2.5
      && input.addToCart7d !== null
      && input.addToCart7d >= 5;
    if (meetsWatchException) {
      return {
        tag: "t14_watch",
        label: "临门一脚·延看至T+21",
        subReason: "CTR≥2.5%且加购≥5",
        actionAdvice: "临门一脚，延看至T+21，排查核价与断码促转化",
        triggeredRedLines,
        sizeStockout,
      };
    }
    return {
      tag: "t14_delist",
      label: "T+14 建议淘汰",
      subReason: input.daysOnline >= 21 ? "在架满21天，近14天0单" : "在架满14天，近14天0单",
      actionAdvice: "人工复核近14天销量及断码影响后决定是否下架",
      triggeredRedLines,
      sizeStockout,
    };
  }

  if (input.daysOnline >= 7) {
    if (impressions < 100) {
      return {
        tag: "t7_rescue",
        label: "T+7 待抢救",
        subReason: "曝光不足100·改词/查类目",
        actionAdvice: "优化标题核心词与长尾词，复核类目与属性完整度",
        triggeredRedLines,
        sizeStockout,
      };
    }
    if (impressions >= 200 && ctrPct !== null && ctrPct < 1.8) {
      return {
        tag: "t7_rescue",
        label: "T+7 待抢救",
        subReason: "高曝低点·换首图/首段钩子",
        actionAdvice: "更换高点击主图与标题前段卖点钩子提升点击率",
        triggeredRedLines,
        sizeStockout,
      };
    }
    if (clicks >= 20 || addToCart >= 2) {
      return {
        tag: "t7_rescue",
        label: "T+7 待抢救",
        subReason: "有流无单·核价/查断码",
        actionAdvice: "复核美区售价竞争力、尺码表与主力码库存状态",
        triggeredRedLines,
        sizeStockout,
      };
    }
    return {
      tag: "t7_rescue",
      label: "T+7 待抢救",
      subReason: "低流待优",
      actionAdvice: "持续优化主图与核心关键词，观察至 T+14",
      triggeredRedLines,
      sizeStockout,
    };
  }

  return {
    tag: "cold_start",
    label: "冷启动期",
    subReason: "上架未满7天",
    actionAdvice: sizeStockout
      ? "冷启动观察期，尽快补齐断码主力尺码"
      : "冷启动观察期，保持主力尺码有货",
    triggeredRedLines,
    sizeStockout,
  };
}
