import { z } from "zod";
import type { SchemaDatabase, SchemaQueryable } from "../../db/schema-db.js";
import { SelectionRequestError } from "./errors.js";
import { chinaDay } from "./radar/shoe-market.js";

export async function migrateShoePerformance(db: SchemaDatabase) {
  await db.exec(`
 CREATE TABLE IF NOT EXISTS shoe_performance_daily(
 selection_id text NOT NULL, store_id text NOT NULL, day date NOT NULL, simulated boolean NOT NULL,
 facts jsonb NOT NULL, PRIMARY KEY(selection_id,store_id,day,simulated));
 CREATE TABLE IF NOT EXISTS shoe_performance_reviews(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,selection_id text NOT NULL, simulated boolean NOT NULL,
 action text NOT NULL,note text NOT NULL, reviewed_at timestamptz NOT NULL);
 CREATE TABLE IF NOT EXISTS shoe_performance_rules(simulated boolean PRIMARY KEY,rules jsonb NOT NULL);
 `);
}
const count = z.int().min(0).max(1e9),
  money = z.number().min(0).max(1e9);
const id = z.string().trim().min(1).max(200);
const daily = z
  .object({
    selectionId: id,
    storeId: id,
    date: z.iso.date(),
    listed: z.iso.date(),
    style: id,
    supplier: id,
    views: count,
    clicks: count,
    carts: count,
    orders: count,
    units: count,
    returns: count,
    revenue: money,
    purchase: money,
    logistics: money,
    loss: money,
  })
  .strict()
  .refine((r) => r.listed <= r.date && r.clicks <= r.views && r.orders <= r.units);
type Fact = z.infer<typeof daily>;
const ratio = z.number().min(0).max(1);
const rules = z
  .object({
    age: z.int().min(1).max(365),
    views: z.int().positive(),
    clicks: z.int().positive(),
    orders: z.int().positive(),
    ctr: ratio,
    conversion: ratio,
    cart: ratio,
    returns: ratio,
    units: z.int().positive(),
  })
  .strict();
type Rules = z.infer<typeof rules>;
const defaults: Rules = {
  age: 7,
  views: 1000,
  clicks: 50,
  orders: 5,
  ctr: 0.01,
  conversion: 0.03,
  cart: 0.12,
  returns: 0.2,
  units: 20,
};
const input = z.union([
  z.object({ rows: z.array(daily).min(1).max(5000) }).strict(),
  z.object({ selectionId: id, simulate: z.literal(true) }).strict(),
  z
    .object({
      selectionId: id,
      action: z.enum(["重点跟进", "继续观察", "确认淘汰", "拉黑复审"]),
      note: z.string().trim().min(1).max(500),
      simulated: z.boolean().default(false),
    })
    .strict(),
  z.object({ rules, simulated: z.boolean().default(false) }).strict(),
]);
type Product = {
  selectionId: string;
  code: string;
  template: string;
  stores: { storeId: string; status: string; draftId?: string }[];
  quote: number;
  unitRevenue: number;
  unitCost: number;
  unitPurchase: number;
  style: string | null;
};
async function products(db: SchemaQueryable) {
  return db.query<Product>(`SELECT p.selection_id AS "selectionId",p.product_code AS code,
 p.publishing_result_json::jsonb->>'templateId' AS template,p.publishing_result_json::jsonb->'stores' AS stores,
 (p.publishing_result_json::jsonb->>'quoteUsd')::float AS quote,
 (p.publishing_result_json::jsonb->>'cost')::float AS "unitPurchase",
 COALESCE(p.publishing_result_json::jsonb->>'unitCost',p.calculations_json::jsonb->>'totalCostCny')::float AS "unitCost",
 COALESCE(p.publishing_result_json::jsonb->>'unitRevenue',p.calculations_json::jsonb->>'targetRevenueCny')::float AS "unitRevenue",
 (SELECT shoe_type FROM auto_selection_candidates WHERE promoted_selection_id=p.selection_id LIMIT 1) AS style
 FROM product_selections p WHERE category='women_shoes' AND publishing_result_json::jsonb->>'kind'='shoe-us-v1'
 AND publishing_result_json::jsonb->>'templateId' IS NOT NULL ORDER BY created_at DESC,selection_id`);
}
function invalid(msg: string): never {
  throw new SelectionRequestError("invalid_request", msg, 400);
}
const dayBefore = (day: string, n: number) => new Date(Date.parse(day) - 86400000 * n).toISOString().slice(0, 10);
export async function savePerformance(db: SchemaDatabase, body: unknown, now: Date) {
  const parsed = input.safeParse(body);
  if (!parsed.success) invalid("检查日期、指标、金额或备注：" + parsed.error.issues[0]?.message);
  const data = parsed.data,
    today = chinaDay(now);
  return db.transaction(async (tx) => {
    if ("rules" in data) {
      await tx.execute(
        "INSERT INTO shoe_performance_rules VALUES ($1,$2) ON CONFLICT(simulated) DO UPDATE SET rules=excluded.rules",
        [data.simulated, JSON.stringify(data.rules)],
      );
      return { saved: 1 };
    }
    const catalog = new Map((await products(tx)).map((p) => [p.selectionId, p]));
    if ("action" in data) {
      if (!catalog.has(data.selectionId)) invalid("找不到对应的七店商品");
      await tx.execute(
        "INSERT INTO shoe_performance_reviews(selection_id,simulated,action,note,reviewed_at) VALUES ($1,$2,$3,$4,$5)",
        [data.selectionId, data.simulated, data.action, data.note, now.toISOString()],
      );
      return { saved: 1 };
    }
    const simulated = "simulate" in data;
    const rows = simulated
      ? catalog.get(data.selectionId)?.stores.map(({ storeId }, i) => ({
          selectionId: data.selectionId,
          storeId,
          date: today,
          listed: dayBefore(today, 15),
          supplier: "模拟工厂",
          style: catalog.get(data.selectionId)?.style || "boot",
          views: 1000,
          clicks: 90 + i,
          carts: 15,
          orders: 6,
          units: 7,
          returns: i % 2,
          revenue: i === 0 ? 650 : 1250,
          purchase: 270,
          logistics: 700,
          loss: 20,
        }))
      : data.rows;
    if (!rows?.length) invalid("没有可同步店铺");
    const seen = new Set<string>();
    for (const r of rows) {
      const p = catalog.get(r.selectionId),
        store = p?.stores.find((s) => s.storeId === r.storeId);
      if (!store || (!simulated && (!store.draftId || store.status !== "published")) || r.date > today)
        invalid("仅接受已发布的关联店铺及非未来日期：" + r.storeId);
      const key = JSON.stringify([r.selectionId, r.storeId, r.date]);
      if (seen.has(key)) invalid("同批次商品店铺日期重复");
      seen.add(key);
    }
    await tx.execute(
      `INSERT INTO shoe_performance_daily SELECT f->>'selectionId',f->>'storeId',(f->>'date')::date,$2,f FROM jsonb_array_elements($1::jsonb) f
 ON CONFLICT(selection_id,store_id,day,simulated) DO UPDATE SET facts=excluded.facts`,
      [JSON.stringify(rows), simulated],
    );
    return { saved: rows.length };
  });
}

const round = (v: number) => Math.round(v * 100) / 100;
const rate = (a: number, b: number) => (b ? a / b : null);
function summarize(facts: Fact[], p: Product, r: Rules) {
  const sum = (
    key:
      | "views"
      | "clicks"
      | "carts"
      | "orders"
      | "units"
      | "returns"
      | "revenue"
      | "purchase"
      | "logistics"
      | "loss",
  ) => round(facts.reduce((s, f) => s + f[key], 0));
  const views = sum("views"),
    clicks = sum("clicks"),
    orders = sum("orders"),
    units = sum("units"),
    returns = sum("returns"),
    carts = sum("carts");
  const revenue = sum("revenue"),
    purchase = sum("purchase"),
    logistics = sum("logistics"),
    loss = sum("loss");
  const cost = round(purchase + logistics + loss),
    profit = round(revenue - cost),
    estimatedRevenue = round(p.unitRevenue * units),
    estimatedCost = round(p.unitCost * units),
    estimatedProfit = round(estimatedRevenue - estimatedCost);
  const ctr = rate(clicks, views),
    conversion = rate(orders, clicks),
    cart = rate(carts, clicks),
    returnRate = rate(returns, units);
  const age = facts.reduce((a, f) => Math.max(a, (Date.parse(f.date) - Date.parse(f.listed)) / 86400000 + 1), 0);
  const days = new Set(facts.map((f) => f.date)).size;
  const reasons: string[] = [];
  let level = "观察中";
  if (age < r.age || views < r.views)
    reasons.push(!days ? "无数据，先补录" : `上架 ${age} 天 / 曝光 ${views}，样本不足，继续观察`);
  else {
    if (ctr !== null && ctr < r.ctr) reasons.push("点击率低，复核主图");
    if (!orders && days >= r.age) reasons.push("长期无动销，复核市场需求");
    else if (
      clicks >= r.clicks &&
      conversion !== null &&
      conversion < r.conversion &&
      (orders < r.orders || (cart ?? 0) < r.cart)
    )
      reasons.push(orders ? "转化低，核对详情与报价" : "有效点击未出单，复核需求");
    if (units >= r.units && returnRate !== null && returnRate >= r.returns) reasons.push("高退货，复核尺码与质量");
    if (profit < 0 && units >= r.units) reasons.push("实际亏损，核对成本");
    if (reasons.length) level = "淘汰预警";
    else if (
      clicks >= r.clicks &&
      orders >= r.orders &&
      profit > 0 &&
      ((cart ?? 0) >= r.cart || (conversion ?? 0) >= r.conversion)
    ) {
      level = "潜力款";
      reasons.push(
        `${clicks} 点击 · ${orders} 单 · 转化 ${round((conversion ?? 0) * 100)}% · 加购 ${round((cart ?? 0) * 100)}%，建议重点跟进`,
      );
    } else reasons.push("成交或利润证据不足，继续观察");
  }
  const contributions = {
    结算价或折扣: round(revenue - estimatedRevenue),
    采购: round(p.unitPurchase * units - purchase),
    物流及其他: round((p.unitCost - p.unitPurchase) * units - logistics),
    退货: -loss,
  };
  return {
    views,
    clicks,
    orders,
    units,
    returns,
    carts,
    revenue,
    purchase,
    logistics,
    loss,
    cost,
    profit,
    margin: rate(profit, revenue),
    estimatedRevenue,
    estimatedCost,
    estimatedProfit,
    delta: round(profit - estimatedProfit),
    ctr,
    conversion,
    cart,
    returnRate,
    days,
    age,
    level,
    reasons,
    contributions,
  };
}
export async function performanceReport(db: SchemaQueryable, days: number, simulated: boolean, now: Date) {
  if (![0, 7, 14, 30].includes(days)) invalid("不支持该统计周期");
  const today = chinaDay(now);
  const config =
    (
      await db.queryOne<{ rules: Rules }>("SELECT rules FROM shoe_performance_rules WHERE simulated=$1", [
        simulated,
      ])
    )?.rules ?? defaults;
  const dailyRows = await db.query<{ facts: Fact }>(
    "SELECT facts FROM shoe_performance_daily WHERE simulated=$1 AND day BETWEEN $2 AND $3 ORDER BY day DESC,store_id",
    [simulated, days ? dayBefore(today, days - 1) : "0001-01-01", today],
  );
  const reviews = await db.query<{ selectionId: string; action: string; note: string; time: string }>(
    'SELECT selection_id AS "selectionId",action,note,reviewed_at AS time FROM shoe_performance_reviews WHERE simulated=$1 ORDER BY id DESC',
    [simulated],
  );
  const items = (await products(db)).map((p) => {
    const facts = dailyRows.filter((x) => x.facts.selectionId === p.selectionId).map((x) => x.facts);
    const stable = (key: "style" | "supplier") =>
      new Set(facts.map((f) => f[key])).size === 1 ? facts[0]?.[key] : undefined;
    const dimensions = {
      品类: "美国女鞋",
      鞋型: p.style && p.style !== "other" ? p.style : stable("style"),
      供应商: stable("supplier"),
      报价带: p.quote < 20 ? "<$20" : p.quote < 40 ? "$20–40" : "≥$40",
    };
    return {
      ...p,
      dimensions,
      total: summarize(facts, p, config),
      stores: p.stores.map((s) => ({
        ...s,
        ...summarize(
          facts.filter((f) => f.storeId === s.storeId),
          p,
          config,
        ),
      })),
      history: reviews.filter((x) => x.selectionId === p.selectionId),
    };
  });
  const groups = ["品类", "鞋型", "报价带", "供应商"].flatMap((key) => {
    const by = new Map<string, typeof items>();
    for (const item of items) {
      const name = item.dimensions[key as keyof typeof item.dimensions];
      if (name && item.total.days) by.set(name, [...(by.get(name) ?? []), item]);
    }
    return [...by].map(([name, products]) => {
      const totals = products.map((x) => x.total),
        sum = (k: "orders" | "units" | "clicks" | "returns" | "revenue" | "profit") =>
          totals.reduce((s, t) => s + t[k], 0);
      const count = totals.length,
        sold = totals.filter((t) => t.orders > 0).length;
      const eligible = totals.filter((t) => t.level !== "观察中");
      const balance = eligible.reduce((s, t) => s + (t.level === "潜力款" ? 1 : -1), 0);
      const adjustment =
        key === "鞋型" && !simulated && days === 30 && name !== "other"
          ? Math.sign(balance) * Math.round((4 * Math.abs(balance)) / count)
          : 0;
      return {
        key,
        name,
        count,
        sellThrough: sold / count,
        conversion: rate(sum("orders"), sum("clicks")),
        returnRate: rate(sum("returns"), sum("units")),
        margin: rate(sum("profit"), sum("revenue")),
        adjustment,
        reason: `潜力 ${eligible.filter((t) => t.level === "潜力款").length} · 预警 ${eligible.filter((t) => t.level === "淘汰预警").length} · 共 ${count} 款`,
      };
    });
  });
  return { today, days, simulated, rules: config, items, groups };
}

export function applyFeedback<T extends { type: string; score: number; detail: string }>(
  ranked: T[],
  groups: Awaited<ReturnType<typeof performanceReport>>["groups"],
) {
  return ranked
    .map((x) => {
      const evidence = groups.find((g) => g.key === "鞋型" && g.name === x.type);
      if (!evidence) return x;
      const change = evidence.adjustment;
      return {
        ...x,
        score: Math.max(0, Math.min(100, x.score + change)),
        detail:
          x.detail +
          ` · 原始 ${x.score} · 近30天同鞋型反馈 ${change > 0 ? "+" : ""}${change}（${evidence.reason}）`,
      };
    })
    .sort((a, b) => b.score - a.score);
}
