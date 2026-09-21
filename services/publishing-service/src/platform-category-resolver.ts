import type { PlatformCategoryCatalog } from "./publishing-browser.js";

type CatalogCategory = PlatformCategoryCatalog["categories"][number];

export type CategoryConfidence = "high" | "medium" | "low";

export interface CategoryCandidate {
  categoryId: string;
  label: string;
  path: string[];
  score: number;
  reason: string;
}

export interface CategoryResolution {
  confidence: CategoryConfidence | "none";
  selectedCategoryId?: string;
  candidates: CategoryCandidate[];
  evidence: string[];
}

export interface CategoryResolutionEvidence {
  title: string;
  standardCategoryId?: string;
  sourceCategoryName?: string;
  sourceCategoryPath?: string[];
  sourceAttributeNames?: string[];
  sourceAttributeValues?: string[];
}

/** 判断发布家族只看类目和标题，不要求调用方提供完整证据。 */
type CategoryScopeEvidence = Partial<Pick<CategoryResolutionEvidence,
  "standardCategoryId" | "sourceCategoryName" | "sourceCategoryPath" | "title">>;

export interface CategoryResolutionAiBoundary {
  rankCategories(input: {
    evidence: CategoryResolutionEvidence;
    candidates: CategoryCandidate[];
  }): Promise<Array<{ categoryId: string; confidence?: number; reason?: string }>>;
}

// 来源参数名（尺码、颜色、图案…）常和无关类目路径偶尔重名，+1 分单独出现不构成类目证据。
const minimumCandidateScore = 2;

// 标准类目到平台类目名称的对照表：平台末级类目的叫法与内部标准类目不完全一致，
// 这里只声明可互相解释的写法，真正的类目 ID 始终来自平台类目目录。
const standardCategoryHints: Record<string, string[]> = {
  "adult-fashion-jewelry.necklace": ["项链", "颈链", "necklace", "pendant"],
  "adult-fashion-jewelry.earring": ["耳饰", "耳环", "耳钉", "earring"],
  "adult-fashion-jewelry.bracelet": ["手链", "手镯", "bracelet", "bangle"],
  "adult-fashion-jewelry.ring": ["戒指", "ring"],
  "women-shoes.pumps": ["高跟鞋", "高跟", "pump", "high heel"],
  "women-shoes.sandals": ["凉鞋", "sandals", "sandal"],
  "women-shoes.slippers": ["拖鞋", "人字拖", "穆勒鞋", "slipper", "flip flop", "mule"],
  "women-shoes.flats": ["单鞋", "平底鞋", "浅口鞋", "flat", "ballet"],
  "women-shoes.loafers": ["乐福鞋", "牛津鞋", "德比鞋", "loafer", "oxford"],
  "women-shoes.boots": ["靴", "boot"],
  "women-shoes.sneakers": ["运动鞋", "休闲鞋", "帆布鞋", "板鞋", "sneaker", "trainer", "canvas"],
  "women-apparel.dresses": ["连衣裙", "吊带裙", "长裙", "dress"],
  "women-apparel.tops": ["上衣", "t恤", "背心", "罩衫", "top", "tee"],
  "women-apparel.blouses": ["衬衫", "衬衣", "雪纺衫", "blouse", "shirt"],
  "women-apparel.hoodies": ["卫衣", "连帽衫", "运动衫", "hoodie", "sweatshirt"],
  "women-apparel.sweaters": ["毛衣", "针织衫", "开衫", "sweater", "cardigan", "knitwear"],
  "women-apparel.jackets": ["夹克", "皮衣", "牛仔外套", "jacket"],
  "women-apparel.coats": ["大衣", "羽绒服", "棉服", "风衣", "coat", "down jacket"],
  "women-apparel.suits": ["西装", "西服", "套装", "blazer", "suit"],
  "women-apparel.pants": ["长裤", "休闲裤", "阔腿裤", "西裤", "运动裤", "pants", "trousers"],
  "women-apparel.jeans": ["牛仔裤", "jeans", "denim"],
  "women-apparel.shorts": ["短裤", "shorts"],
  "women-apparel.skirts": ["半身裙", "短裙", "a字裙", "skirt"],
  "women-apparel.jumpsuits": ["连体裤", "连体衣", "背带裤", "jumpsuit", "romper"],
  "women-apparel.loungewear": ["家居服", "睡衣", "睡袍", "浴袍", "loungewear", "pajama"],
  "women-apparel.swimwear": ["泳衣", "泳装", "比基尼", "swimsuit", "bikini"],
};

const genericFamilyHints: Record<string, string[]> = {
  "women-shoes": ["鞋", "shoe", "footwear"],
  "women-apparel": ["女装", "服装", "apparel", "clothing"],
};

// 同一个标准类目下的细分写法：来源类目或标题出现 from 时，按顺序优先匹配 to 里的末级类目。
// 平台末级类目名称与 1688 说法差别很大（例如"长筒靴"对应"及膝靴/中筒靴"），靠这里消歧。
const subtypeTokens: Record<string, Array<{ from: string[]; to: string[] }>> = {
  "women-shoes.boots": [
    { from: ["长筒", "高筒", "长靴", "及膝"], to: ["及膝", "中筒", "过膝"] },
    { from: ["过膝", "大腿靴"], to: ["过膝"] },
    { from: ["中筒", "中靴"], to: ["中筒", "及膝"] },
    { from: ["短靴", "马丁", "切尔西", "及踝", "踝靴", "机车靴"], to: ["及踝", "短靴"] },
    { from: ["雪地"], to: ["雪地靴"] },
    { from: ["雨靴", "雨鞋"], to: ["雨鞋"] },
    { from: ["裤靴", "长裤靴"], to: ["裤靴"] },
  ],
  "women-shoes.sandals": [
    { from: ["高跟"], to: ["高跟凉鞋"] },
    { from: ["平底", "平跟"], to: ["平底凉鞋"] },
    { from: ["运动", "户外"], to: ["运动凉鞋"] },
  ],
  "women-shoes.slippers": [
    { from: ["人字", "夹趾"], to: ["人字拖"] },
    { from: ["穆勒"], to: ["穆勒鞋"] },
  ],
  "women-apparel.dresses": [
    { from: ["长款", "长裙", "拖地"], to: ["长裙", "及地"] },
    { from: ["短款", "短裙", "迷你"], to: ["短裙", "迷你"] },
    { from: ["中长", "midi"], to: ["中长"] },
  ],
  "women-apparel.tops": [
    { from: ["t恤", "短袖", "印花t"], to: ["t恤", "短袖"] },
    { from: ["背心", "吊带", "cami"], to: ["背心", "吊带"] },
  ],
};
const genericLeafTokens = ["女士鞋", "女士服装", "女士", "女式", "女款", "女鞋", "女装",
  "women", "woman", "ladies", "lady", "apparel", "clothing"];

/** 当前发布范围支持自动识别并预取字段方案的类目家族。 */
export const supportedPublicationScopes = ["women-shoes", "women-apparel"] as const;

export type SupportedPublicationScope = (typeof supportedPublicationScopes)[number];

// 标准类目先在本地类目目录里收敛到对应家族分支，再做打分匹配。
// 收敛结果为空时回退到完整目录，避免识别范围收得太窄反而无候选。
export function scopeCatalogForStandardCategory(
  categories: CatalogCategory[],
  standardCategoryId: string | undefined,
): CatalogCategory[] {
  return scopeCatalogForEvidence(
    categories,
    standardCategoryId === undefined ? {} : { standardCategoryId },
  );
}

/**
 * 收敛候选范围：有标准类目时按标准类目，没有时按来源类目和标题推断的发布家族。
 * 不收敛就会拿整棵平台类目树打分，玩具、首饰这些无关末级类目会被泛化的来源参数名误命中。
 */
export function scopeCatalogForEvidence(
  categories: CatalogCategory[],
  evidence: CategoryScopeEvidence,
): CatalogCategory[] {
  const scope = supportedPublicationScopes.find((candidate) =>
    evidence.standardCategoryId?.startsWith(candidate)) ?? evidenceScope(evidence);
  if (!scope) return categories;
  const scoped = categories.filter((category) =>
    category.leaf !== false && matchesCatalogScope(category, scope));
  return scoped.length ? scoped : categories;
}

/** 支持自动识别的类目家族下所有末级类目，用于预取字段方案。 */
export function supportedScopeLeaves(categories: CatalogCategory[]): CatalogCategory[] {
  const seen = new Set<string>();
  return categories.filter((category) => {
    if (category.leaf === false) return false;
    const supported = supportedPublicationScopes.some((scope) => matchesCatalogScope(category, scope));
    if (!supported || seen.has(category.id)) return false;
    seen.add(category.id);
    return true;
  });
}

/**
 * 把发布范围名收敛成受支持的范围：「女鞋」「女装」「women shoes」这类写法是内部叫法，
 * 不是平台类目名，认不出来时返回 undefined，由调用方决定怎么处理。
 * 只认词表里写明的范围名：像「女士单鞋」这种既不是平台类目名、也不是范围名的输入要保持报错，
 * 否则一次拼写差异就会把采集范围悄悄放大到整个家族。
 */
export function publicationScopeForName(name: string): SupportedPublicationScope | undefined {
  const text = normalize(name);
  if (!text) return undefined;
  return supportedPublicationScopes.find((scope) => scopeTokens[scope]?.explicit.test(text));
}

/** 某个发布范围下的全部平台末级类目。 */
export function scopeLeaves(
  categories: CatalogCategory[],
  scope: SupportedPublicationScope,
): CatalogCategory[] {
  return categories.filter((category) =>
    category.leaf !== false && matchesCatalogScope(category, scope));
}

const scopeTokens: Record<string, { explicit: RegExp; keyword: RegExp }> = {
  "women-shoes": {
    explicit: /(?:女鞋|女士鞋|女靴|women['s]*shoes?|womensshoes?|womenfootwear|ladiesfootwear)/,
    keyword: /(?:鞋|靴|shoe|boot|sandal|slipper|flat|loafer|pump|heel|sneaker|trainer)/,
  },
  "women-apparel": {
    explicit: /(?:女装|女士服装|women['s]*apparel|women['s]*clothing|ladieswear)/,
    keyword: /(?:裙|衬衫|衬衣|卫衣|毛衣|针织|西服|西装|外套|夹克|皮衣|大衣|羽绒|棉服|风衣|裤|t恤|体恤|上衣|背心|吊带|睡衣|家居服|浴袍|泳衣|泳装|比基尼|连体衣|dress|skirt|blouse|shirt|hoodie|sweater|sweatshirt|jacket|coat|pants|trousers|jeans|shorts|jumpsuit|romper|pajama|swimsuit|bikini)/,
  },
};

// 类目路径和证据文本共用一份家族词表，避免“什么算女鞋/女装”出现第二套写法。
function matchesScopeText(text: string, scope: string): boolean {
  const tokens = scopeTokens[scope];
  if (!tokens) return false;
  return tokens.explicit.test(text) || (/(?:女士|女)/.test(text) && tokens.keyword.test(text));
}

function matchesCatalogScope(category: CatalogCategory, scope: string): boolean {
  return matchesScopeText(normalize([
    category.label,
    ...(category.path?.map((segment) => segment.label) ?? []),
  ].join(" ")), scope);
}

/** 从来源类目和标题里认发布家族；认不出来时返回 undefined，调用方保留完整目录。 */
function evidenceScope(
  evidence: CategoryScopeEvidence,
): (typeof supportedPublicationScopes)[number] | undefined {
  const text = normalize([
    evidence.title ?? "",
    evidence.sourceCategoryName ?? "",
    ...(evidence.sourceCategoryPath ?? []),
  ].join(" "));
  return supportedPublicationScopes.find((scope) => matchesScopeText(text, scope));
}

export function resolvePlatformCategory(
  catalog: Pick<PlatformCategoryCatalog, "categories" | "truncated">,
  evidence: CategoryResolutionEvidence,
): CategoryResolution {
  const truncated = catalog.truncated === true;
  const activeSubtype = selectSubtypeRule(evidence);
  const leaves = scopeCatalogForEvidence(catalog.categories, evidence)
    .filter((category) => category.leaf !== false);
  const candidates = leaves.flatMap((category) => {
    const path = (category.path?.map((segment) => segment.label) ?? []).filter(Boolean);
    const pathLabels = path.length ? path : [category.label];
    const pathText = normalize(pathLabels.join(" "));
    const hints = evidence.standardCategoryId
      ? standardCategoryHints[evidence.standardCategoryId] ?? []
      : [];
    let score = 0;
    const reasons: string[] = [];
    const matchedHint = hints.find((hint) => pathText.includes(normalize(hint)));
    if (matchedHint) {
      score += 6;
      reasons.push(`标准类目:${matchedHint}`);
    } else if (familyHints(evidence.standardCategoryId)
      .some((hint) => pathText.includes(normalize(hint)))) {
      score += 2;
      reasons.push(`标准类目:${evidence.standardCategoryId}`);
    }
    if (activeSubtype) {
      const subtype = subtypeBonus(activeSubtype.rule, pathText);
      if (subtype) {
        score += subtype.bonus;
        reasons.push(`细分:${activeSubtype.from}→${subtype.to}`);
      }
    }
    const distinctive = distinctiveLeafToken(normalize(category.label));
    const sourceSegments = [
      ...(evidence.sourceCategoryPath ?? []),
      ...(evidence.sourceCategoryName ? [evidence.sourceCategoryName] : []),
    ].map((segment) => normalize(segment)).filter((segment) => segment.length >= 2);
    const matchedSource = sourceSegments.find((segment) =>
      pathText.includes(segment) || (distinctive.length >= 2 && segment.includes(distinctive)));
    if (matchedSource) {
      score += 5;
      reasons.push(`来源类目:${matchedSource}`);
    }
    if (distinctive.length >= 2 && normalize(evidence.title).includes(distinctive)) {
      score += 3;
      reasons.push(`标题:${distinctive}`);
    }
    const attributeNames = (evidence.sourceAttributeNames ?? [])
      .map((name) => normalize(name)).filter((name) => name.length >= 2);
    if (attributeNames.some((name) => pathText.includes(name))) {
      score += 1;
      reasons.push("来源参数");
    }
    return score >= minimumCandidateScore
      ? [{
        categoryId: category.id,
        label: category.label,
        path: pathLabels,
        score,
        reason: reasons.join(" / "),
      }]
      : [];
  }).sort((left, right) =>
    right.score - left.score || left.categoryId.localeCompare(right.categoryId));

  const top = candidates[0];
  if (!top) {
    return {
      confidence: "none",
      candidates: [],
      evidence: [...describeEvidence(evidence), ...(truncated ? ["catalog-truncated"] : [])],
    };
  }
  const margin = top.score - (candidates[1]?.score ?? 0);
  const measured: CategoryConfidence | "none" = top.score >= 6 && margin >= 2
    ? "high"
    : top.score >= 4 && margin >= 1
      ? "medium"
      : "low";
  // 类目树读取被截断时可能缺少更合适的末级类目，自动采用降为中等置信度并标记待复核。
  const confidence: CategoryConfidence | "none" = (truncated || activeSubtype?.conflict === true)
    && measured === "high"
    ? "medium"
    : measured;
  return {
    confidence,
    ...(confidence === "high" || confidence === "medium"
      ? { selectedCategoryId: top.categoryId }
      : {}),
    candidates: candidates.slice(0, 5),
    evidence: [
      ...describeEvidence(evidence),
      ...(truncated ? ["catalog-truncated"] : []),
      ...(activeSubtype?.conflict ? ["subtype-conflict"] : []),
    ],
  };
}

export async function resolvePlatformCategoryWithAi(
  catalog: Pick<PlatformCategoryCatalog, "categories" | "truncated">,
  evidence: CategoryResolutionEvidence,
  ai: CategoryResolutionAiBoundary | undefined,
): Promise<CategoryResolution> {
  const resolved = resolvePlatformCategory(catalog, evidence);
  if (!ai || resolved.confidence === "high" || !resolved.candidates.length) return resolved;
  try {
    const ranking = await ai.rankCategories({ evidence, candidates: resolved.candidates });
    const ordered = ranking.flatMap((entry) => {
      const candidate = resolved.candidates.find((item) => item.categoryId === entry.categoryId);
      return candidate ? [{
        ...candidate,
        reason: entry.reason ?? candidate.reason,
        aiConfidence: entry.confidence,
      }] : [];
    });
    if (!ordered.length) return resolved;
    const best = ordered[0]!;
    // AI 只用于打破规则无法区分的候选；低于 0.75 的排序不作自动采用。
    const confidence: CategoryConfidence = (best.aiConfidence ?? 0) >= 0.75 ? "medium" : "low";
    return {
      confidence,
      ...(confidence === "medium" ? { selectedCategoryId: best.categoryId } : {}),
      candidates: [...ordered.map((entry): CategoryCandidate => ({
        categoryId: entry.categoryId,
        label: entry.label,
        path: entry.path,
        score: entry.score,
        reason: entry.reason,
      })),
      ...resolved.candidates.filter((candidate) =>
        !ordered.some((entry) => entry.categoryId === candidate.categoryId))]
        .slice(0, 5),
      evidence: [...resolved.evidence, "ai-ranked"],
    };
  } catch {
    return resolved;
  }
}

/**
 * 细分写法命中：来源类目优先于标题，命中第一条规则后只按这条规则排序候选，
 * 避免"马丁靴"和"长筒靴"这类互相冲突的说法把多个末级类目并列拉高。
 */
/**
 * 选出本次识别生效的细分规则：来源类目优先于标题，命中一条规则后只按这条规则排序候选，
 * 避免"马丁靴"和"长筒靴"这类互相冲突的说法把多个末级类目并列拉高。
 */
function selectSubtypeRule(
  evidence: CategoryResolutionEvidence,
): { from: string; rule: { from: string[]; to: string[] }; conflict: boolean } | undefined {
  const rules = evidence.standardCategoryId ? subtypeTokens[evidence.standardCategoryId] : undefined;
  if (!rules) return undefined;
  const sourceText = normalize([
    evidence.sourceCategoryName ?? "",
    ...(evidence.sourceCategoryPath ?? []),
  ].join(" "));
  const pick = (text: string) => {
    const normalized = normalize(text);
    for (const rule of rules) {
      const from = rule.from.find((token) => normalized.includes(normalize(token)));
      if (from) return { from, rule };
    }
    return undefined;
  };
  const sourcePick = pick(sourceText);
  const titlePick = pick(evidence.title ?? "");
  const chosen = sourcePick ?? titlePick;
  if (!chosen) return undefined;
  // 来源类目说短靴、标题说长筒靴这类冲突时，仍然采用来源类目，但降级为待复核。
  const conflict = Boolean(sourcePick && titlePick && sourcePick.rule !== titlePick.rule);
  return { ...chosen, conflict };
}

/** 按生效的细分规则给候选加分：to 列表越靠前，加分越高。 */
function subtypeBonus(rule: { to: string[] }, pathText: string): { to: string; bonus: number } | undefined {
  for (const [index, token] of rule.to.entries()) {
    if (pathText.includes(normalize(token))) {
      return { to: token, bonus: Math.max(2, 5 - index) };
    }
  }
  return undefined;
}

function distinctiveLeafToken(pathText: string): string {
  let token = pathText;
  for (const generic of genericLeafTokens) {
    token = token.split(normalize(generic)).join("");
  }
  return token;
}

/** 父类标准类目（例如 women-apparel）只做家族级提示，不指定具体款式。 */
function familyHints(standardCategoryId: string | undefined): string[] {
  const scope = supportedPublicationScopes.find((candidate) =>
    standardCategoryId === candidate);
  return scope ? genericFamilyHints[scope] ?? [] : [];
}

function describeEvidence(evidence: CategoryResolutionEvidence): string[] {
  return [
    ...(evidence.standardCategoryId ? [`standard-category:${evidence.standardCategoryId}`] : []),
    ...(evidence.sourceCategoryName ? [`source-category:${evidence.sourceCategoryName}`] : []),
    ...(evidence.sourceCategoryPath?.length ? [`source-category-path:${evidence.sourceCategoryPath.join(">")}`] : []),
    ...(evidence.title ? [`title:${evidence.title}`] : []),
  ];
}

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}
