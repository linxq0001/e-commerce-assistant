import { describe, expect, it } from "vitest";
import {
  DUPLICATE_STATUS_LABELS,
  ENGINE_LABELS,
  RULE_TYPE_LABELS,
  VERDICT_META,
  formatDimensionLabel,
  formatIntentLabel,
  formatLifecycleMeta,
  formatMissing,
  formatMissingField,
  formatRiskStatusMeta,
  formatScoreTier,
} from "../../src/components/selection-radar/radar-labels";

describe("radar-labels", () => {
  it("maps intent keys to readable Chinese labels and falls back safely", () => {
    expect(formatIntentLabel("wide_fit_comfort")).toBe("宽脚/舒适脚感");
    expect(formatIntentLabel("wedding_party_occasion")).toBe("婚礼/派对场景");
    expect(formatIntentLabel("office_commute")).toBe("职场通勤");
    expect(formatIntentLabel("custom_new_intent")).toBe("custom new intent");
  });

  it("maps scoring dimensions and missing fields to Chinese labels", () => {
    expect(formatDimensionLabel("demand")).toBe("需求热度");
    expect(formatDimensionLabel("fitRisk")).toBe("合规与退货安全度");
    expect(formatDimensionLabel("unknown_dim")).toBe("unknown_dim");

    expect(formatMissingField("benchmarkPriceUsd")).toBe("竞品售价或采购价");
    expect(formatMissingField("supplierQuotes")).toBe("1688 工厂报价");
    expect(formatMissingField("customField")).toBe("customField");
  });

  it("maps lifecycle stages, risk statuses, engines, verdicts, duplicates and rule types", () => {
    expect(formatLifecycleMeta("emerging").label).toBe("萌芽期");
    expect(formatLifecycleMeta("seasonal_upcoming").tone).toBe("warning");
    expect(formatLifecycleMeta("unknown_stage").label).toBe("unknown_stage");

    expect(formatRiskStatusMeta("clear").label).toBe("可做");
    expect(formatRiskStatusMeta("blocked_brand")).toEqual({ label: "品牌禁卖", tone: "danger" });
    expect(formatRiskStatusMeta("blocked_ip")).toEqual({ label: "侵权禁卖", tone: "danger" });
    expect(formatRiskStatusMeta("blocked_custom").label).toBe("已拦截禁卖");

    expect(ENGINE_LABELS.market_pull).toBe("市场热搜找款");
    expect(ENGINE_LABELS.supplier_push).toBe("1688 货源测款");
    expect(ENGINE_LABELS.hybrid_verified).toBe("市场+货源双验证");

    expect(VERDICT_META.go.label).toBe("建议上架");
    expect(VERDICT_META.watch.label).toBe("先观察");
    expect(VERDICT_META.reject.label).toBe("不建议做");

    expect(DUPLICATE_STATUS_LABELS.exact_match).toBe("店内已有同款");
    expect(RULE_TYPE_LABELS.self_brand_term).toBe("平台自营品牌词");
  });

  it("formats score tiers accurately", () => {
    expect(formatScoreTier(82)).toEqual({ label: "强烈推荐", tone: "success" });
    expect(formatScoreTier(75)).toEqual({ label: "强烈推荐", tone: "success" });
    expect(formatScoreTier(60)).toEqual({ label: "值得一看", tone: "warning" });
    expect(formatScoreTier(55)).toEqual({ label: "值得一看", tone: "warning" });
    expect(formatScoreTier(40)).toEqual({ label: "一般", tone: "muted" });
    expect(formatScoreTier(Number.NaN)).toEqual({ label: "一般", tone: "muted" });
  });

  it("formats nullish or non-finite values as 暂无数据 instead of MISSING", () => {
    expect(formatMissing(null)).toBe("暂无数据");
    expect(formatMissing(undefined)).toBe("暂无数据");
    expect(formatMissing(Number.NaN)).toBe("暂无数据");
    expect(formatMissing(null, (v) => `$${v}`)).toBe("暂无数据");
    expect(formatMissing(18.5, (v) => `$${v}`)).toBe("$18.5");
    expect(formatMissing(0)).toBe("0");
  });
});
