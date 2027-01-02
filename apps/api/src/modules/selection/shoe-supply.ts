import { checkShoeQuote } from "@commerce/contracts";
import { calculateQuoteUsdForProfitRate, PRESET_65_10_DISCOUNT_RATE, PRESET_65_10_PROFIT_RATE } from "./pricing-plans.js";

export function shoeQuote(cost: number, fx: number) {
  const rate = PRESET_65_10_DISCOUNT_RATE;
  const floor = calculateQuoteUsdForProfitRate(cost, fx, rate, PRESET_65_10_PROFIT_RATE);
  return checkShoeQuote(floor, cost * (1 + PRESET_65_10_PROFIT_RATE), rate, fx);
}

export function parseShoeSales(raw: string | null, onePairPerItem = false) {
  // 只在同一段指标里认定周期、成交口径和计量单位，不从低价或回头率标签推断。
  // 仅合并两端单位一致的区间，保留原文以便复核。
  const text = (raw ?? "").replace(/(\d万?)\s*(双|件)\s*[-~至–—到～]\s*(\d+万?)\s*\2/g, "$1-$3$2");
  const matches = [...text.matchAll(/(近30天|最近30天|过去30天|月销|累计)?\s*(成交|已售|销量|付款)?\s*[:：]?\s*(\d+(?:\.\d+)?)(万)?(?:\s*[-~至–]\s*(\d+)(万)?)?(\+)?\s*(双|件|笔|人|元)(?!\s*(?:起批|以上|以下|左右|起售|装|套|\+))/g)];
  const rows = matches.filter(m => m[1] || m[2]);
  const m = rows.length === 1 ? rows[0] : matches.length === 1 ? matches[0] : undefined;
  const period = m?.[1] ?? null;
  const unit = m?.[8] ?? null;
  const lower = m ? Number(m[3]) * (m[4] ? 10000 : 1) : null;
  const upper = !m || m[7] ? null : m[5] ? Number(m[5]) * (m[6] ? 10000 : 1) : lower;
  const prefix = m ? text.slice(Math.max(0, m.index - 8), m.index) : "";
  const suffix = m ? text.slice(m.index + m[0].length).trimStart() : "";
  const proven = !/^(?:[-~–—至到～或+＋起]|[/／]?\s*(?:全店|店铺|全网))/.test(suffix) &&
    !/店铺|全店|同款合计|预估|预计|约计|全网/.test(prefix) &&
    period?.endsWith("30天") && m?.[2] === "成交" &&
    (unit === "双" || (unit === "件" && onePairPerItem)) && lower !== null &&
    Number.isSafeInteger(lower) && (upper === null || (Number.isSafeInteger(upper) && upper >= lower));
  let status: "review" | "priority" | "pass" | "reject" = "review";
  if (proven && lower !== null) {
    if (lower >= 100) status = "priority";
    else if (lower >= 30) status = "pass";
    else if (upper !== null && upper < 30) status = "reject";
  }
  return { raw, period, unit, lower, upper, status };
}

export interface ShoeVerification {
  productId: string;
  sales: string;
  target: string;
  onePairPerItem: boolean;
  dropship: boolean;
  singlePair: boolean;
  dispatch48h: boolean;
  inStock: boolean;
  packedWeight: boolean;
  unitPrice: boolean;
  exact: boolean;
  freight: boolean;
}

export function shoeChecks(raw: string | null, proof?: ShoeVerification) {
  const original = parseShoeSales(raw, proof?.onePairPerItem === true);
  const sales = original.status === "review" && proof?.sales ? parseShoeSales(proof.sales, proof.onePairPerItem === true) : original;
  const missing: string[] = [];
  if (sales.status === "review") missing.push("近30天成交双数");
  if (proof?.dropship !== true) missing.push("一件代发");
  if (proof?.singlePair !== true) missing.push("一双起批");
  if (proof?.dispatch48h !== true) missing.push("48小时发货");
  if (proof?.inStock !== true || !proof.target?.trim()) missing.push("目标色码现货");
  if (proof?.packedWeight !== true) missing.push("包装重");
  if (proof?.unitPrice !== true) missing.push("单双采购价");
  if (proof?.freight !== true) missing.push("国内运费");
  return { sales, missing };
}

export function readVerification(value: unknown, productId: string): ShoeVerification | undefined {
  if (!value || typeof value !== "object") return;
  const r = value as Record<string, unknown>;
  if (r.productId !== productId) return;
  return {
    productId, sales: typeof r.sales === "string" ? r.sales.trim() : "",
    target: typeof r.target === "string" ? r.target.trim() : "",
    onePairPerItem: r.onePairPerItem === true, dropship: r.dropship === true,
    singlePair: r.singlePair === true, dispatch48h: r.dispatch48h === true,
    inStock: r.inStock === true, packedWeight: r.packedWeight === true,
    unitPrice: r.unitPrice === true, exact: r.exact === true, freight: r.freight === true,
  };
}
