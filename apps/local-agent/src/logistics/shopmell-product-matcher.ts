import type { ShopmellColorAiMatcher } from "./shopmell-bind-ai.js";

export interface ParsedOrderItemSpec {
  spu: string;
  colorRaw: string;
  sizeRaw: string;
  normalizedSize: string;
  rawSku: string;
}

export interface ShopmellCandidateSku {
  spsku: string;
  sku0: string;
  specText: string;
}

export interface ParsedCandidateSku extends ShopmellCandidateSku {
  spu: string;
  sku0ColorSlug: string;
  specColor: string;
  normalizedSize: string;
}

export type ShopmellMatchResult =
  | {
      status: "matched";
      candidate: ShopmellCandidateSku;
      method: "deterministic_exact" | "deterministic_group" | "ai";
      detail: string;
    }
  | {
      status: "unmatched";
      reasonCode: "spu_not_found" | "size_unmatched" | "color_unmatched" | "ambiguous";
      detail: string;
    };

interface ColorSynonymGroup {
  groupId: string;
  subgroups: ReadonlyArray<readonly string[]>;
}

/**
 * 常见鞋服颜色双向映射组（英文 ↔ 中文 ↔ 拼音）。
 * subgroup 表达精确色度（如 深棕 vs 棕色），groupId 表达大类颜色归属。
 */
const COLOR_GROUPS: readonly ColorSynonymGroup[] = [
  {
    groupId: "black",
    subgroups: [["black", "blk", "黑色", "黑", "heise", "hei"]],
  },
  {
    groupId: "white",
    subgroups: [
      ["white", "wht", "purewhite", "白色", "白", "纯白", "纯白色", "baise", "bai", "chunbai"],
      ["offwhite", "cream", "ivory", "米白", "米白色", "乳白", "乳白色", "奶白", "奶白色", "象牙白", "mibai", "mibaise", "rubai", "naibai", "xiangyabai"],
    ],
  },
  {
    groupId: "beige",
    subgroups: [
      ["beige", "sand", "oatmeal", "米色", "米黄", "米黄色", "燕麦色", "mise", "mihuang", "yanmaise"],
      ["apricot", "nude", "lightapricot", "杏色", "浅杏", "裸色", "裸粉色", "xingse", "qianxing", "luose"],
    ],
  },
  {
    groupId: "brown",
    subgroups: [
      ["brown", "棕色", "棕", "zongse", "zong"],
      ["darkbrown", "chocolate", "espresso", "深棕", "深棕色", "巧克力色", "shenzong", "shenzongse"],
      ["coffee", "mocha", "咖啡", "咖啡色", "咖色", "摩卡", "摩卡色", "kafei", "kafeise", "kase", "moka", "mokase"],
      ["chestnut", "caramel", "rustbrown", "栗色", "焦糖", "焦糖色", "红棕", "红棕色", "lise", "jiaotang", "jiaotangse", "hongzong"],
    ],
  },
  {
    groupId: "khaki",
    subgroups: [
      ["khaki", "卡其", "卡其色", "kaqi", "kaqise"],
      ["camel", "tan", "taupe", "lightbrown", "驼色", "浅棕", "浅棕色", "浅咖", "浅咖色", "tuose", "qianzong", "qianzongse", "qianka"],
    ],
  },
  {
    groupId: "angolared",
    subgroups: [["angolared", "安哥拉红", "安哥拉红色", "angelahong", "angelahongse"]],
  },
  {
    groupId: "red",
    subgroups: [
      ["red", "crimson", "scarlet", "红色", "红", "大红", "大红色", "正红", "正红色", "hongse", "hong", "dahong", "zhenghong"],
      ["burgundy", "wine", "winered", "maroon", "claret", "酒红", "酒红色", "暗红", "枣红", "枣红色", "勃艮第", "jiuhong", "jiuhongse", "zaohong", "anhong"],
    ],
  },
  {
    groupId: "pink",
    subgroups: [
      ["pink", "lightpink", "blush", "rose", "粉色", "粉", "浅粉", "粉红", "粉红色", "橡皮粉", "fense", "fen", "fenhong", "fenhongse"],
      ["fuchsia", "magenta", "hotpink", "rosepink", "玫红", "玫红色", "桃红", "meihong", "meihongse"],
    ],
  },
  {
    groupId: "grey",
    subgroups: [
      ["grey", "gray", "灰色", "灰", "huise", "hui"],
      ["lightgrey", "lightgray", "silvergrey", "浅灰", "浅灰色", "银灰", "银灰色", "qianhui", "yinhui"],
      ["darkgrey", "darkgray", "charcoal", "深灰", "深灰色", "炭灰", "shenhui", "tanhui"],
    ],
  },
  {
    groupId: "silver",
    subgroups: [["silver", "metallicsilver", "银色", "银", "亮银", "yinse", "yin"]],
  },
  {
    groupId: "gold",
    subgroups: [
      ["gold", "golden", "金色", "金", "jinse", "jin"],
      ["champagne", "香槟", "香槟色", "香槟金", "xiangbin", "xiangbinse", "xiangbinjin"],
      ["rosegold", "玫瑰金", "meiguijin"],
    ],
  },
  {
    groupId: "blue",
    subgroups: [
      ["blue", "royalblue", "cobalt", "蓝色", "蓝", "宝蓝", "宝蓝色", "lanse", "lan", "baolan"],
      ["lightblue", "skyblue", "babyblue", "浅蓝", "浅蓝色", "天蓝", "天蓝色", "qianlan", "tianlan"],
      ["navy", "navyblue", "darkblue", "藏青", "藏青色", "深蓝", "深蓝色", "藏蓝", "藏蓝色", "cangqing", "cangqingse", "shenlan", "canglan"],
      ["denim", "牛仔蓝", "niuzaialan", "niuzailan"],
    ],
  },
  {
    groupId: "green",
    subgroups: [
      ["green", "绿色", "绿", "lvse", "lv"],
      ["darkgreen", "emerald", "墨绿", "墨绿色", "深绿", "深绿色", "molv", "shenlv"],
      ["armygreen", "olive", "sage", "军绿", "军绿色", "橄榄绿", "junlv", "ganlanlv"],
      ["mint", "lightgreen", "薄荷绿", "浅绿", "浅绿色", "bohelv", "qianlv"],
    ],
  },
  {
    groupId: "yellow",
    subgroups: [["yellow", "mustard", "lemon", "黄色", "黄", "姜黄", "姜黄色", "柠檬黄", "huangse", "huang", "jianghuang"]],
  },
  {
    groupId: "purple",
    subgroups: [["purple", "violet", "lavender", "lilac", "plum", "紫色", "紫", "浅紫", "香芋紫", "葡萄紫", "zise", "zi", "qianzi", "xiangyuzi"]],
  },
  {
    groupId: "orange",
    subgroups: [["orange", "rust", "coral", "peach", "橙色", "橙", "橘色", "橘红", "焦橘", "chengse", "cheng", "juse", "ju"]],
  },
  {
    groupId: "leopard",
    subgroups: [["leopard", "cheetah", "豹纹", "baowen"]],
  },
  {
    groupId: "snake",
    subgroups: [["snake", "蛇纹", "shewen"]],
  },
  {
    groupId: "zebra",
    subgroups: [["zebra", "斑马纹", "banmawen"]],
  },
  {
    groupId: "multicolor",
    subgroups: [["multicolor", "multi", "colorful", "拼色", "撞色", "花色", "彩色", "混色", "pinse", "zhuangse", "huase", "caise"]],
  },
];

const TOKEN_TO_SUBGROUP = new Map<string, { groupId: string; subgroupId: string }>();

for (const group of COLOR_GROUPS) {
  group.subgroups.forEach((subgroup, index) => {
    const subgroupId = `${group.groupId}:${index}`;
    for (const token of subgroup) {
      TOKEN_TO_SUBGROUP.set(normalizeColorKey(token), {
        groupId: group.groupId,
        subgroupId,
      });
    }
  });
}

const SIZE_PATTERN = /^(?:(?:CN|EUR|EU|US|UK|SIZE)\s*[-_:]?\s*)?(\d{2,3}(?:\.\d+)?)\s*(?:码)?$/i;

export function normalizeSize(rawSize: string): string {
  const trimmed = rawSize.trim();
  const match = SIZE_PATTERN.exec(trimmed);
  if (match?.[1]) return match[1];
  return trimmed
    .replace(/^(?:CN|EUR|EU|US|UK)\s*[-_:]?\s*/i, "")
    .replace(/码$/u, "")
    .trim()
    .toUpperCase();
}

function isLikelySize(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (SIZE_PATTERN.test(trimmed)) return true;
  return /^(?:XXS|XS|S|M|L|XL|XXL|2XL|3XL|4XL|ONE\s*SIZE|均码)$/i.test(trimmed);
}

/**
 * 解析订单卡片中的 SKU / 规格文本，例如：
 * - `829765886774 - Black-CN36`
 * - `829765886774-Black(黑色)-CN36`
 * - `829765886774 - 黑色-36`
 */
export function parseOrderItemSpec(rawSku: string, rawSpec = ""): ParsedOrderItemSpec | null {
  for (const source of [rawSku, rawSpec]) {
    const cleaned = source.replace(/^(?:SKU|规格)\s*[:：]\s*/i, "").trim();
    if (!cleaned) continue;

    // 兼容 `829765886774_heise_36` 写法
    const underscoreMatch = /^([A-Za-z0-9]+)_([^_]+)_([^_]+)$/.exec(cleaned);
    if (underscoreMatch) {
      const [, spu, part1, part2] = underscoreMatch;
      const [colorRaw, sizeRaw] = resolveColorAndSizePair(part1!, part2!);
      if (spu && colorRaw && sizeRaw) {
        return {
          spu,
          colorRaw,
          sizeRaw,
          normalizedSize: normalizeSize(sizeRaw),
          rawSku: cleaned,
        };
      }
    }

    // 优先匹配 `<spu> - <rest>` 或 `<spu>-<rest>`
    const spuMatch = /^([A-Za-z0-9]{4,})\s*[-–—]\s*(.+)$/.exec(cleaned);
    if (!spuMatch) continue;
    const spu = spuMatch[1]!.trim();
    const rest = spuMatch[2]!.trim();
    const separator = rest.lastIndexOf("-");
    if (separator > 0 && separator < rest.length - 1) {
      const left = rest.slice(0, separator).trim();
      const right = rest.slice(separator + 1).trim();
      const [colorRaw, sizeRaw] = resolveColorAndSizePair(left, right);
      if (colorRaw && sizeRaw) {
        return {
          spu,
          colorRaw,
          sizeRaw,
          normalizedSize: normalizeSize(sizeRaw),
          rawSku: cleaned,
        };
      }
    }
  }
  return null;
}

/**
 * 解析「绑定商品」弹窗内的候选子 SKU 卡片。
 */
export function parseCandidateSku(candidate: ShopmellCandidateSku): ParsedCandidateSku | null {
  const sku0 = candidate.sku0.trim();
  const specCleaned = candidate.specText.replace(/^规格\s*[:：]\s*/i, "").trim();
  if (!sku0) return null;

  const sku0Parts = sku0.split("_").map((part) => part.trim()).filter(Boolean);
  let spu = "";
  let sku0ColorSlug = "";
  let sku0Size = "";
  if (sku0Parts.length >= 3) {
    spu = sku0Parts[0]!;
    const maybeSize = sku0Parts[sku0Parts.length - 1]!;
    const maybeColor = sku0Parts.slice(1, -1).join("_");
    if (isLikelySize(maybeSize)) {
      sku0ColorSlug = maybeColor;
      sku0Size = maybeSize;
    } else if (sku0Parts.length === 3 && isLikelySize(sku0Parts[1]!)) {
      sku0Size = sku0Parts[1]!;
      sku0ColorSlug = sku0Parts[2]!;
    } else {
      sku0ColorSlug = maybeColor;
      sku0Size = maybeSize;
    }
  }

  let specColor = "";
  let specSize = "";
  if (specCleaned) {
    const parts = specCleaned.split(/[-–—/]/).map((part) => part.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const last = parts[parts.length - 1]!;
      const first = parts[0]!;
      if (isLikelySize(last) && !isLikelySize(first)) {
        specSize = last;
        specColor = parts.slice(0, -1).join("-");
      } else if (isLikelySize(first) && !isLikelySize(last)) {
        specSize = first;
        specColor = parts.slice(1).join("-");
      } else {
        specColor = parts.slice(0, -1).join("-");
        specSize = last;
      }
    }
  }

  const resolvedSize = specSize || sku0Size;
  if (!spu && !resolvedSize) return null;

  return {
    ...candidate,
    spu,
    sku0ColorSlug,
    specColor,
    normalizedSize: normalizeSize(resolvedSize),
  };
}

// 此货号的旧仓库只记录两种颜色。出现其他规格时恢复完整款式核对。
function confirmedWarehouseColor(order: ParsedOrderItemSpec, candidates: ParsedCandidateSku[]) {
  if (order.spu !== "1071309160225") return;
  if (!candidates.every((item) => item.spu === order.spu && (
    (item.specColor === "黑色" && item.sku0ColorSlug === "heise") ||
    (item.specColor === "酒红" && item.sku0ColorSlug === "jiuhong")
  ))) return;
  const key = normalizeColorKey(order.colorRaw);
  if (key === "blacklongsleeve") return "黑色";
  if (key === "angolaredlongsleeve") return "酒红";
}

export function buildHistoricalColorSlugMap(
  records: ReadonlyArray<{ orderSku: string; matchedSku0: string }>,
): ReadonlyMap<string, string> {
  const slugsByKey = new Map<string, Set<string>>();
  for (const record of records) {
    const orderItem = parseOrderItemSpec(record.orderSku);
    const candidate = parseCandidateSku({ sku0: record.matchedSku0, spsku: "", specText: "" });
    if (!orderItem || !candidate || !candidate.sku0ColorSlug) continue;
    if (candidate.spu.toLowerCase() !== orderItem.spu.toLowerCase()) continue;
    const key = `${orderItem.spu.toLowerCase()}::${normalizeColorKey(orderItem.colorRaw)}`;
    let slugs = slugsByKey.get(key);
    if (!slugs) {
      slugs = new Set<string>();
      slugsByKey.set(key, slugs);
    }
    slugs.add(candidate.sku0ColorSlug.toLowerCase());
  }
  const resolved = new Map<string, string>();
  for (const [key, slugs] of slugsByKey) {
    if (slugs.size === 1) {
      resolved.set(key, [...slugs][0]!);
    }
  }
  return resolved;
}

export async function matchShopmellCandidate(
  orderItem: ParsedOrderItemSpec,
  candidates: ShopmellCandidateSku[],
  aiFallback?: ShopmellColorAiMatcher,
  options?: { historicalColorSlugs?: ReadonlyMap<string, string> | undefined },
): Promise<ShopmellMatchResult> {
  const parsedCandidates = candidates
    .map(parseCandidateSku)
    .filter((item): item is ParsedCandidateSku => item !== null);

  const sameSpuCandidates = parsedCandidates.filter(
    (candidate) => !candidate.spu || candidate.spu.toLowerCase() === orderItem.spu.toLowerCase(),
  );
  if (sameSpuCandidates.length === 0) {
    return {
      status: "unmatched",
      reasonCode: "spu_not_found",
      detail: `未在弹窗中找到 SPU ${orderItem.spu} 对应的候选商品。`,
    };
  }

  const orderStyle = splitStyle(orderItem.colorRaw).style;
  const warehouseColor = confirmedWarehouseColor(orderItem, sameSpuCandidates);
  const sameStyle = sameSpuCandidates.filter((candidate) => warehouseColor
    ? candidate.specColor === warehouseColor
    : candidateStyle(candidate) === orderStyle);
  if (!sameStyle.length) {
    return {
      status: "unmatched",
      reasonCode: "color_unmatched",
      detail: `SPU ${orderItem.spu} 未匹配到款式「${orderItem.colorRaw}」。`,
    };
  }

  // 32 和 48 固定取同色同款的最小码和最大码，即使商品也有标称尺码。
  const suffix = sharedColorSuffix(sameSpuCandidates);
  const direction = resolveSizeDirection(orderItem.normalizedSize);
  const eligible = direction
    ? extremeSizesByVariant(sameStyle, direction)
    : sameStyle.filter((candidate) => candidate.normalizedSize === orderItem.normalizedSize);
  if (eligible.length) {
    if (warehouseColor) {
      const match = await matchColorInCandidates(eligible, { ...orderItem, colorRaw: warehouseColor }, "");
      return { ...match, detail: `按已确认的仓库对应关系「${orderItem.colorRaw} → ${warehouseColor}」${match.detail}` };
    }
    return matchColorInCandidates(eligible, orderItem, suffix, aiFallback, options?.historicalColorSlugs);
  }

  return {
    status: "unmatched",
    reasonCode: "size_unmatched",
    detail: `SPU ${orderItem.spu} 下没有匹配尺码 ${orderItem.normalizedSize} 的候选 SKU。`,
  };
}

function resolveSizeDirection(normalizedSize: string): "max" | "min" | null {
  if (normalizedSize === "48") return "max";
  if (normalizedSize === "32") return "min";
  return null;
}

function parseNumericSize(normalizedSize: string): number | null {
  const trimmed = normalizedSize.trim();
  if (!/^\d{2,3}(?:\.\d+)?$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

// 在辨认颜色前保留每种规格的目标尺码，不能让其他款式的尺码范围决定候选。
function extremeSizesByVariant(candidates: ParsedCandidateSku[], direction: "max" | "min") {
  const groups = new Map<string, ParsedCandidateSku[]>();
  for (const candidate of candidates) {
    const size = parseNumericSize(candidate.normalizedSize);
    if (size === null) continue;
    const key = candidate.specColor || candidate.sku0ColorSlug || candidate.sku0;
    const group = groups.get(key);
    const previous = Number(group?.[0]?.normalizedSize);
    if (!group || (direction === "max" ? size > previous : size < previous)) {
      groups.set(key, [candidate]);
    } else if (size === previous) {
      group.push(candidate);
    }
  }
  return [...groups.values()].flat();
}

// ShopMell 把款式写在颜色字段中。款式必须一致，不能像表面材质一样省略。
const STYLE_SUFFIXES = [
  ["longsleeve", "长筒", "changtong"],
  ["shortsleeve", "短筒", "duantong"],
  ["upgradedversion", "升级版", "shengjiban"],
  ["crossstrap", "交叉带", "jiaochadai"],
];

function splitStyle(raw: string) {
  const key = normalizeColorKey(raw);
  for (const aliases of STYLE_SUFFIXES) {
    const suffix = aliases.find((alias) => key.endsWith(alias));
    if (suffix) return { style: aliases[0], color: key.slice(0, -suffix.length) };
  }
  return { style: undefined, color: raw };
}

function candidateStyle(candidate: ParsedCandidateSku) {
  const spec = splitStyle(candidate.specColor).style;
  const slug = splitStyle(candidate.sku0ColorSlug).style;
  if (spec && slug && spec !== slug) return null;
  return spec ?? slug;
}

// 只有整件商品的多个颜色都带相同尾注，才可省略该尾注。
function sharedColorSuffix(candidates: ParsedCandidateSku[]) {
  const labels = new Set(candidates.map((item) => normalizeColorKey(item.specColor)));
  if (labels.size < 2) return "";
  let suffix: string | undefined;
  for (const label of labels) {
    let end = label.length;
    while (end > 0 && !TOKEN_TO_SUBGROUP.has(label.slice(0, end))) end--;
    const rest = label.slice(end);
    if (!end || !rest || (suffix !== undefined && suffix !== rest)) return "";
    suffix = rest;
  }
  return suffix ?? "";
}

function partitionCandidatesByColor(
  candidates: ParsedCandidateSku[],
  orderItem: ParsedOrderItemSpec,
  suffix: string,
): { exactMatches: ParsedCandidateSku[]; groupMatches: ParsedCandidateSku[] } {
  const { style, color } = splitStyle(orderItem.colorRaw);
  const orderColorVariants = extractColorTokens(color);
  const exactMatches: ParsedCandidateSku[] = [];
  const groupMatches: ParsedCandidateSku[] = [];

  for (const candidate of candidates) {
    const candidateTokens = [candidate.specColor, candidate.sku0ColorSlug]
      .map(splitStyle)
      .filter((part) => part.style === style)
      .flatMap((part) => extractColorTokens(part.color));
    if (suffix) candidateTokens.push(normalizeColorKey(candidate.specColor).slice(0, -suffix.length));
    const level = compareColorTokens(orderColorVariants, candidateTokens);
    if (level === "exact") exactMatches.push(candidate);
    else if (!style && level === "group") groupMatches.push(candidate);
  }
  return { exactMatches, groupMatches };
}

async function matchColorInCandidates(
  candidates: ParsedCandidateSku[],
  orderItem: ParsedOrderItemSpec,
  suffix: string,
  aiFallback?: ShopmellColorAiMatcher,
  historicalColorSlugs?: ReadonlyMap<string, string>,
): Promise<ShopmellMatchResult> {
  const direction = resolveSizeDirection(orderItem.normalizedSize);
  const detailPrefix = (candidate: ParsedCandidateSku) => direction
    ? `尺码 ${orderItem.normalizedSize} 已按${direction === "max" ? "最大码" : "最小码"} ${candidate.normalizedSize} `
    : "";
  const { exactMatches, groupMatches } = partitionCandidatesByColor(candidates, orderItem, suffix);
  const historicalSlug = historicalColorSlugs?.get(
    `${orderItem.spu.toLowerCase()}::${normalizeColorKey(orderItem.colorRaw)}`,
  );
  const narrowByHistory = (pool: ParsedCandidateSku[]): ShopmellMatchResult | undefined => {
    if (!historicalSlug) return undefined;
    const narrowed = pool.filter((candidate) => candidate.sku0ColorSlug.toLowerCase() === historicalSlug);
    if (narrowed.length !== 1) return undefined;
    const winner = narrowed[0]!;
    return {
      status: "matched",
      candidate: winner,
      method: "deterministic_group",
      detail: `${detailPrefix(winner)}沿用历史绑定颜色映射 ${winner.sku0}（${winner.specText || winner.spsku}）`,
    };
  };

  if (exactMatches.length === 1) {
    const winner = exactMatches[0]!;
    return {
      status: "matched",
      candidate: winner,
      method: "deterministic_exact",
      detail: `${detailPrefix(winner)}精确匹配 ${winner.sku0}（${winner.specText || winner.spsku}）`,
    };
  }
  if (exactMatches.length > 1) {
    const historicalWinner = narrowByHistory(exactMatches);
    if (historicalWinner) return historicalWinner;
    return {
      status: "unmatched",
      reasonCode: "ambiguous",
      detail: `订单 ${orderItem.rawSku} 精确命中 ${exactMatches.length} 条候选（${exactMatches.map((c) => c.sku0).join("、")}），已跳过。`,
    };
  }

  if (groupMatches.length === 1) {
    const winner = groupMatches[0]!;
    return {
      status: "matched",
      candidate: winner,
      method: "deterministic_group",
      detail: `${detailPrefix(winner)}颜色映射匹配 ${winner.sku0}（${winner.specText || winner.spsku}）`,
    };
  }
  if (groupMatches.length > 1) {
    const historicalWinner = narrowByHistory(groupMatches);
    if (historicalWinner) return historicalWinner;
    return {
      status: "unmatched",
      reasonCode: "ambiguous",
      detail: `订单 ${orderItem.rawSku} 在同色系下匹配到 ${groupMatches.length} 条候选（${groupMatches.map((c) => c.sku0).join("、")}），已跳过。`,
    };
  }

  const historicalFallbackWinner = narrowByHistory(candidates);
  if (historicalFallbackWinner) return historicalFallbackWinner;

  const aiCandidates = candidates.filter((candidate) => candidate.spu.toLowerCase() === orderItem.spu.toLowerCase());
  if (aiFallback && aiCandidates.length > 0) {
    try {
      const aiChoice = await aiFallback({
        spu: orderItem.spu,
        orderColor: orderItem.colorRaw,
        orderSize: [...new Set(aiCandidates.map((candidate) => candidate.normalizedSize))].join("、"),
        orderSkuRaw: orderItem.rawSku,
        candidates: aiCandidates.map((candidate) => ({
          sku0: candidate.sku0,
          spsku: candidate.spsku,
          specText: candidate.specText,
        })),
      });
      if (aiChoice.sku0) {
        const choices = aiCandidates.filter(
          (candidate) => candidate.sku0.toLowerCase() === aiChoice.sku0!.toLowerCase(),
        );
        if (choices.length === 1) {
          const chosen = choices[0]!;
          return {
            status: "matched",
            candidate: chosen,
            method: "ai",
            detail: `${detailPrefix(chosen)}AI 匹配 ${chosen.sku0}${aiChoice.reason ? `（${aiChoice.reason}）` : ""}`,
          };
        }
      }
    } catch {
      // AI 请求失败时不阻塞流程，继续返回未匹配状态。
    }
  }

  return {
    status: "unmatched",
    reasonCode: "color_unmatched",
    detail: `SPU ${orderItem.spu} 订单尺码 ${orderItem.normalizedSize} 下未匹配到颜色「${orderItem.colorRaw}」。`,
  };
}

function resolveColorAndSizePair(first: string, second: string): [string, string] {
  if (isLikelySize(first) && !isLikelySize(second)) {
    return [second, first];
  }
  return [first, second];
}

function normalizeColorKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

const FINISH_MODIFIER_PREFIXES = [
  "glossy",
  "matte",
  "patent",
  "suede",
  "velvet",
  "satin",
  "glitter",
  "metallic",
  "shiny",
  "shimmery",
  "sparkly",
  "sequin",
  "lacquer",
  "fauxleather",
  "leather",
  "pu",
  "漆皮",
  "亮面",
  "亮皮",
  "liangpi",
  "哑光",
  "磨砂",
  "绒面",
  "丝绒",
] as const;

function stripFinishModifiers(normalizedKey: string): string {
  let current = normalizedKey;
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefix of FINISH_MODIFIER_PREFIXES) {
      if (current.startsWith(prefix) && current.length > prefix.length + 1) {
        current = current.slice(prefix.length);
        changed = true;
        break;
      }
    }
  }
  return current;
}

function extractColorTokens(raw: string): string[] {
  const tokens = new Set<string>();
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const pushVariant = (value: string) => {
    const normalized = normalizeColorKey(value);
    if (!normalized) return;
    tokens.add(normalized);
    const pattern = /^(leopard|cheetah|snake|zebra)(?:print|pattern)$/.exec(normalized)?.[1];
    if (pattern) tokens.add(pattern);
    const stripped = stripFinishModifiers(normalized);
    if (stripped && stripped !== normalized) {
      tokens.add(stripped);
    }
  };

  const parenMatch = /^([^(（]+)[(（]([^)）]+)[)）]$/.exec(trimmed);
  if (parenMatch) {
    const outer = normalizeColorKey(parenMatch[1]!);
    const inner = normalizeColorKey(parenMatch[2]!);
    if (compareColorTokens([outer], [inner]) === "exact") pushVariant(outer);
    else pushVariant(outer + inner);
  } else {
    pushVariant(trimmed);
  }
  return [...tokens].filter(Boolean);
}

function compareColorTokens(
  orderTokens: string[],
  candidateTokens: string[],
): "exact" | "group" | "none" {
  for (const orderToken of orderTokens) {
    for (const candidateToken of candidateTokens) {
      if (orderToken === candidateToken) return "exact";
      const left = TOKEN_TO_SUBGROUP.get(orderToken);
      const right = TOKEN_TO_SUBGROUP.get(candidateToken);
      if (left && right && left.subgroupId === right.subgroupId) {
        return "exact";
      }
    }
  }
  for (const orderToken of orderTokens) {
    for (const candidateToken of candidateTokens) {
      const left = TOKEN_TO_SUBGROUP.get(orderToken);
      const right = TOKEN_TO_SUBGROUP.get(candidateToken);
      if (left && right && left.groupId === right.groupId) {
        return "group";
      }
    }
  }
  return "none";
}
