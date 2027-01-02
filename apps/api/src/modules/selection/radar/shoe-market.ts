import { z } from "zod";
import {
  defaultBrandBlocklist,
  estimateWomenShoeWeight,
  isOffSeasonShoe,
  matchesBlockedBrand,
} from "../auto-selection-rules.js";
import { SelectionRequestError } from "../errors.js";
import { parseCsvObjects, parseNumberOrRangeMid, parsePercentValue } from "./connectors/csv-utils.js";

const board = z.object({
  site: z.literal("US"),
  category: z.literal("women_shoes"),
  start: z.iso.date(),
  end: z.iso.date(),
  total: z.number().int().positive(),
  csv: z.union([z.string().min(1), z.array(z.record(z.string(), z.string()))]),
});
const market = z.object({
  products: board,
  popular: board,
  rising: board,
  store: z.string().trim().min(1).max(80),
  target: z.number().int().min(10).max(20).default(15),
});
const clean = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
export const chinaDay = (now: Date) => new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
function invalid(message: string): never {
  throw new SelectionRequestError("invalid_request", message, 400);
}

export function readBoards(input: unknown, now: Date) {
  const parsed = market.safeParse(input);
  if (!parsed.success) invalid("请核对美国站女鞋三榜、店铺、日期、榜单总数和每日目标（10–20）");
  const { products, popular, rising, store, target } = parsed.data;
  const { start, end } = products;
  if (start > end || end > chinaDay(now)) invalid("统计期无效");
  function rows(b: z.infer<typeof board>) {
    if (b.start !== start || b.end !== end) invalid("三榜统计期不一致");
    const list = typeof b.csv === "string" ? parseCsvObjects(b.csv) : b.csv;
    if (
      list.length !== Math.min(200, b.total) ||
      list.some(
        (r, i) =>
          r.rank !== String(i + 1) ||
          (r.site && r.site !== "US") ||
          (r.category &&
            (!/女士鞋子|women shoes|women_shoes/i.test(r.category) ||
              /鞋配|鞋垫|shoe accessor|insole/i.test(r.category))) ||
          (r.start && r.start !== start) ||
          (r.end && r.end !== end),
      )
    )
      invalid("请核对榜单站点、类目、统计期和连续排名 1–N");
    return list;
  }
  function words(b: z.infer<typeof board>) {
    const list = rows(b).map((r) => {
      const term = r.original_search_term?.trim();
      if (!term || r.search_popularity === undefined || r.search_growth_rate === undefined)
        invalid("词榜缺少原词、人气或增速列");
      return { term, rank: Number(r.rank), popularity: r.search_popularity, growth: r.search_growth_rate };
    });
    if (new Set(list.map((w) => clean(w.term))).size !== list.length) invalid("词榜重复，请核对分页");
    return list;
  }
  const items = rows(products).map((r) => {
    const id = (r.product_id || r.goods_id || r.skc || r.goods_sn || "").trim().toLowerCase();
    const title = r.title || r.product_title || r.goods_name;
    const image = r.main_image_url || r.image_url;
    if (/^rank-/.test(id) || !/^[a-z0-9_-]+$/.test(id) || !title || !image || !/^https?:\/\//.test(image))
      invalid("商品缺少有效标识、标题或图片");
    const url =
      r.product_url ||
      r.url ||
      (/^\d+$/.test(id) ? "https://us.shein.com/-p-" + id + ".html" : "https://us.shein.com/pdsearch/" + id + "/");
    if (!/^https:\/\/us\.shein\.com\//i.test(url)) invalid("需要美国站商品链接");
    const urlId = /-p-(\d+)/.exec(url)?.[1];
    if (urlId && /^\d+$/.test(id) && urlId !== id) invalid("商品链接与标识不一致");
    return {
      id,
      title,
      image,
      url,
      rank: Number(r.rank),
      price: parseNumberOrRangeMid(r.price_usd),
      relation: r.spu || r.product_relation_id || "",
      reviews: Number(r.review_count) || 0,
      terms: (r.keywords || r.search_terms || "")
        .split(/[|;,]/)
        .map((s) => s.trim())
        .filter(Boolean),
    };
  });
  if (new Set(items.map((i) => i.id)).size !== items.length) invalid("商品榜重复商品或重复分页");
  return {
    site: products.site,
    category: products.category,
    start,
    end,
    items,
    popular: words(popular),
    rising: words(rising),
    stores: [store],
    target,
  };
}

export type Boards = ReturnType<typeof readBoards>;

export function marketTrend(rank: number, previous: (number | null)[]) {
  const [last, older] = previous;
  if (last === undefined) return "证据不足";
  if (last === null) return "新入榜";
  if (last - rank >= 20) return "快速上升";
  if (older && older < last && last < rank) return "持续下降";
  if (rank <= 50 && last <= 50) return "持续热销";
  return "证据不足";
}

const broadWord =
  /^(for|women'?s?|ladies|girls?|female|fashion|casual|new|cute|comfortable|shoes?|boots?|sandals?|heels?|sneakers?|flats?|slippers?|slides?)$/i;
const promotion = /\b(shein|sale|promo|discount|coupon|clearance|black friday|deals?|free shipping|flash sale)\b/i;
export function rankShoes(current: Boards, history: Boards[], orders: Map<string, number>, now: Date) {
  const size = Date.parse(current.end) - Date.parse(current.start);
  const prev: Boards[] = [];
  for (const h of history) {
    if (
      h.end >= (prev.at(-1)?.end ?? current.end) ||
      h.items.length !== current.items.length ||
      Date.parse(h.end) - Date.parse(h.start) !== size
    )
      continue;
    if (Date.parse(prev.at(-1)?.end ?? current.end) - Date.parse(h.end) !== 86400000) break;
    prev.push(h);
    if (prev.length === 2) break;
  }
  const index = (words: Boards["popular"]) => new Map(words.map((w) => [clean(w.term), w]));
  const pop = index(current.popular),
    growth = index(current.rising);
  return current.items
    .map((item) => {
      const type = estimateWomenShoeWeight(item.title).shoeType;
      const ranks = prev.map((h) => h.items.find((i) => i.id === item.id)?.rank ?? null);
      const trend = item.rank ? marketTrend(item.rank, ranks) : "证据不足";
      const count = orders.get(type);
      const points = {
        rank: item.rank ? Math.ceil((25 * (201 - item.rank)) / 200) : null,
        trend: { 证据不足: null, 新入榜: 6, 持续热销: 12, 快速上升: 15, 持续下降: 0 }[trend],
        popular: null as number | null,
        rising: null as number | null,
        orders: count === undefined ? null : Math.min(15, count * 5),
        season: type === "other" ? null : isOffSeasonShoe(item.title, now) ? 0 : 10,
      };
      const evidence: string[] = [];
      for (const term of new Set(item.terms.map(clean))) {
        const p = pop.get(term),
          g = growth.get(term);
        if (!p && !g) continue;
        const ignored =
          term.split(" ").every((word) => broadWord.test(word)) ||
          promotion.test(term) ||
          !!matchesBlockedBrand(term, defaultBrandBlocklist);
        const rate = parsePercentValue(g?.growth);
        const a =
          p && (parseNumberOrRangeMid(p.popularity) ?? 0) > 0 ? Math.ceil((15 * (201 - p.rank)) / 200) : null;
        const b = g && rate !== null ? (rate > 0 ? Math.ceil((20 * (201 - g.rank)) / 200) : 0) : null;
        if (!ignored) {
          if (b !== null && b > (a ?? -1)) points.rising = Math.max(points.rising ?? 0, b);
          else if (a !== null) points.popular = Math.max(points.popular ?? 0, a);
        }
        evidence.push(
          [
            term,
            p && "人气#" + p.rank + " " + p.popularity,
            g && "增速#" + g.rank + " " + g.growth,
            ignored ? "不加分" : b !== null && b > (a ?? -1) ? "计增速" : a !== null ? "计人气" : "待核",
          ]
            .filter(Boolean)
            .join(" "),
        );
      }
      const values = Object.values(points);
      const score = values.reduce<number>((sum, x) => sum + (x ?? 0), 0);
      const detail = [
        current.start + " 至 " + current.end,
        (item.rank ? "商品#" + item.rank : "补充竞品") + " " + type,
        trend + "（此前 " + (ranks.map((r) => r ?? "榜外").join("/") || "无") + "）",
        "覆盖 " + values.filter((x) => x !== null).length + "/6",
        ["排名", "趋势", "人气", "增速", "出单", "季节"]
          .map((name, i) => name + (values[i] ?? "待核") + "/" + [25, 15, 15, 20, 15, 10][i])
          .join(" "),
        count === undefined ? "" : "同类 " + count + " 单",
        ...evidence,
      ]
        .filter(Boolean)
        .join(" · ");
      return { item, type, score, points, detail, trend };
    })
    .sort((a, b) => b.score - a.score || a.item.rank - b.item.rank);
}
