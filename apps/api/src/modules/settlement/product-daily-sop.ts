export type ProductDailySopTag =
  | "cold_start"
  | "t7_rescue"
  | "t14_watch"
  | "t14_delist"
  | "potential"
  | "active";

export interface ProductDailySopInput {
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

function hasAnyTraffic(input: ProductDailySopInput): boolean {
  return (
    input.impressions7d !== null
    || input.clicks7d !== null
    || input.addToCart7d !== null
    || input.impressions1d !== null
    || input.clicks1d !== null
    || input.addToCart1d !== null
  );
}

/**
 * Evaluates the 14-day fast-test & elimination SOP diagnosis for an online SKC.
 */
export function diagnoseProductDailySop(input: ProductDailySopInput): ProductDailySopDiagnosis {
  const sizeStockout = input.regularSizeCount > 0 && input.outOfStockSizes.length > 0;
  const triggeredRedLines: string[] = [];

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

  if (input.daysOnline !== null && input.daysOnline >= 14) {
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
      subReason: input.daysOnline >= 21 ? "在架满21天仍0单" : "在架满14天0单",
      actionAdvice: "建议淘汰下架，释放店铺动销权重与额度",
      triggeredRedLines,
      sizeStockout,
    };
  }

  if (input.daysOnline !== null && input.daysOnline >= 7 && input.daysOnline <= 13) {
    if (!hasAnyTraffic(input)) {
      return {
        tag: "t7_rescue",
        label: "T+7 待抢救",
        subReason: "7天0单·待采集流量诊断",
        actionAdvice: "点击「紫鸟一键采集流量」补齐曝光/点击后定位抢救方向",
        triggeredRedLines,
        sizeStockout,
      };
    }

    const use7d =
      input.impressions7d !== null
      || input.clicks7d !== null
      || input.addToCart7d !== null;
    const impressions = use7d ? (input.impressions7d ?? 0) : (input.impressions1d ?? 0);
    const clicks = use7d ? (input.clicks7d ?? 0) : (input.clicks1d ?? 0);
    const ctrPct = use7d ? input.ctr7dPct : input.ctr1dPct;
    const addToCart = use7d ? (input.addToCart7d ?? 0) : (input.addToCart1d ?? 0);

    if (impressions < 100) {
      return {
        tag: "t7_rescue",
        label: "T+7 待抢救",
        subReason: "无流量·改词/查类目",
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
    subReason: input.daysOnline === null ? "未获取首次上架时间" : "上架未满7天",
    actionAdvice: sizeStockout
      ? "冷启动观察期，尽快补齐断码主力尺码"
      : "冷启动观察期，保持主力尺码有货",
    triggeredRedLines,
    sizeStockout,
  };
}
