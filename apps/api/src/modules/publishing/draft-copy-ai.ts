import {
  readDraftCopyAiConfig,
  type DraftCopyAiConfig,
} from "./draft-copy-ai-config.js";
import {
  detectWomenShoesSubcategory,
  extractConfirmedHotColors,
  getWomenShoesSeoProfile,
  inspectWomenShoesSeoIssues,
  womenShoesVisualEvidence,
} from "./shein-women-shoes-seo.js";
import {
  detectWomenBroochesSubcategory,
  getWomenBroochesSeoProfile,
  inspectWomenBroochesSeoIssues,
} from "./shein-women-brooches-seo.js";

/** 标题上限按 Unicode code point 计数；提示词、解析、保存和发布就绪四层共用这一份。 */
export const maxDraftCopyTitleLength = 150;
export const targetDraftCopyTitleMinLength = 100;
export const targetDraftCopyTitleMaxLength = 145;
export const draftCopyPromptVersion = "draft-copy-v10";
export const initialDraftCopyTemperature = 0.3;
export const maxSearchKeywordsCount = 10;

export function draftCopyTitleLength(value: string): number {
  return [...value].length;
}

/** 生成用的文本证据：视觉买手简报与确认参数占主导，1688 原标题降级为补充背景。 */
export interface DraftCopyEvidence {
  platform: string;
  sourceTitle: string;
  sourceCategoryName?: string;
  sourceCategoryPath?: string[];
  standardCategoryId?: string | null;
  productCategoryScope?: "women_shoes" | "women_apparel" | "women_brooches" | "general";
  visualTags?: string[];
  visualBrief?: {
    productPositioning?: string;
    silhouetteAndDetails?: string[];
    wearingOccasions?: string[];
    occasionSuggestion?: string;
    misleadingSourceTerms?: string[];
  };
  sourceParameters: Array<{ name: string; value: string }>;
  variantValues: string[];
}

export interface DraftCopyResult {
  title: string;
  description: string;
  searchKeywords: string[];
  provider: string;
  model: string;
  promptVersion: string;
}

export interface DraftCopyAiBoundary {
  generateCopy(evidence: DraftCopyEvidence): Promise<DraftCopyResult>;
}

export class DraftCopyAiError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly code: string,
  ) {
    super(message);
    this.name = "DraftCopyAiError";
  }
}

/**
 * 统一的文案 AI 边界：超时、HTTP 错误分类、严格 JSON 解析和输出校验都在这里，
 * 认领与草稿业务不直接解析供应商响应。
 */
export function createDraftCopyAi(
  config: DraftCopyAiConfig | undefined = readDraftCopyAiConfig(),
  fetchImpl: typeof fetch = fetch,
): DraftCopyAiBoundary | undefined {
  if (!config) return undefined;
  return {
    async generateCopy(evidence) {
      const occasion = detectCopyCategoryScope(evidence) === "women_shoes"
        ? evidence.visualBrief?.occasionSuggestion
        : undefined;
      const models = [config.model, ...config.fallbackModels];
      let lastError: DraftCopyAiError | undefined;
      for (const model of models) {
        try {
          const thinkingOpt = (config.provider === "zhipu" || /bigmodel\.cn/i.test(config.baseUrl)) && !/thinking/i.test(model)
            ? { thinking: { type: "disabled" } }
            : {};
          const payload = await postChatCompletion(config, fetchImpl, {
            model,
            temperature: initialDraftCopyTemperature,
            ...thinkingOpt,
            messages: [{ role: "user", content: draftCopyPrompt(evidence) }],
          });
          let copy = parseDraftCopy(payload);
          const issues = inspectDraftCopyNaturalness(copy, evidence);
          if (issues.length) {
            const rewritePayload = await postChatCompletion(config, fetchImpl, {
              model,
              temperature: 0,
              ...thinkingOpt,
              messages: [{ role: "user", content: draftCopyPrompt(evidence, issues.join("；")) }],
            });
            copy = parseDraftCopy(rewritePayload);
            const remainingIssues = inspectDraftCopyNaturalness(copy, evidence);
            if (remainingIssues.length) {
              throw new DraftCopyAiError(
                `The generated copy contained unnatural literal translation phrasing: ${remainingIssues.join(", ")}.`,
                true,
                "unnatural_translation_copy",
              );
            }
          }
          if (occasion && !copy.description.includes(occasion)) {
            const withOccasion = { ...copy, description: `${copy.description}\n• ${occasion}` };
            if (!inspectDraftCopyNaturalness(withOccasion, evidence).length) copy = withOccasion;
          }
          return { ...copy, provider: config.provider, model, promptVersion: draftCopyPromptVersion };
        } catch (error) {
          if (!(error instanceof DraftCopyAiError)) throw error;
          lastError = error;
          // 鉴权或配额类失败换模型也没用，直接失败让运营人员看到原因。
          if (!error.retryable) throw error;
        }
      }
      throw lastError ?? new DraftCopyAiError("The draft copy provider returned nothing.", true, "empty_response");
    },
  };
}

export function detectCopyCategoryScope(evidence: DraftCopyEvidence): "women_shoes" | "women_apparel" | "women_brooches" | "general" {
  if (evidence.productCategoryScope) return evidence.productCategoryScope;
  const visualPositioning = evidence.visualBrief?.productPositioning ?? "";
  if (/胸针|胸花|领针|\b(?:brooch(?:es)?|lapel[- ]pins?|enamel[- ]pins?|collar[- ]pins?|scarf[- ]pins?|badge[- ]pins?|breastpins?|corsages?)\b/i.test(visualPositioning)) {
    return "women_brooches";
  }
  if (/鞋|靴|\b(?:shoes?|boots?|booties|sandals?|slides?|loafers?|slippers?|sneakers?|pumps?|flats|clogs?|mules?|mary[- ]janes?)\b/i.test(visualPositioning)) {
    return "women_shoes";
  }
  const standard = (evidence.standardCategoryId ?? "").toLowerCase();
  if (standard.includes("brooch") || standard.includes("women-accessories")) return "women_brooches";
  if (standard.includes("shoes")) return "women_shoes";
  if (standard.includes("apparel") || standard.includes("clothing") || standard.includes("dress")) return "women_apparel";
  const text = `${evidence.sourceCategoryPath?.join(" ") ?? ""} ${evidence.sourceCategoryName ?? ""} ${evidence.sourceTitle}`;
  if (/胸针|胸花|领针|丝巾扣|防走光扣|brooch|lapel[\s-]?pin|enamel[\s-]?pin|collar[\s-]?pin|scarf[\s-]?pin|badge[\s-]?pin|breastpin|corsage/i.test(text)) {
    return "women_brooches";
  }
  if (/鞋|靴|拖|凉鞋|乐福|高跟|shoe|heel|boot|sandal|loafer|slipper|sneaker|pump|flat/i.test(text)) {
    return "women_shoes";
  }
  if (/裙|衣|裤|衫|外套|卫衣|毛衣|连体|泳|dress|top|blouse|shirt|sweater|coat|jacket|pant|jean|skirt|jumpsuit/i.test(text)) {
    return "women_apparel";
  }
  return "general";
}

export function draftCopyPrompt(evidence: DraftCopyEvidence, correctiveFeedback?: string): string {
  const scope = detectCopyCategoryScope(evidence);
  const shoesProfile = scope === "women_shoes"
    ? getWomenShoesSeoProfile(detectWomenShoesSubcategory(evidence))
    : undefined;
  const broochesProfile = scope === "women_brooches"
    ? getWomenBroochesSeoProfile(detectWomenBroochesSubcategory(evidence))
    : undefined;
  const confirmedHotColors = scope === "women_shoes"
    ? extractConfirmedHotColors(evidence)
    : [];
  const titleFormula = shoesProfile
    ? shoesProfile.titleFormula
    : broochesProfile
      ? broochesProfile.titleFormula
      : scope === "women_apparel"
        ? "Women's + [核心风格/廓形] + [领型/袖型/工艺亮点] + [美式高频服饰主词], [穿搭场景短语]"
        : "Women's + [核心风格/设计亮点] + [结构细节] + [美式高频品类主词], [使用场景短语]";
  const brief = evidence.visualBrief;
  const fewShotExample = shoesProfile
    ? shoesProfile.fewShotExample
    : broochesProfile
      ? broochesProfile.fewShotExample
      : scope === "women_apparel"
      ? [
          "【SHEIN US 爆款对照示例】",
          "❌ 切勿写成机翻堆词：\"Women's 2026 New French Style Square Neck Chiffon Long Sleeve Shirt Loose Commuter Top Cross-Border\"",
          "✅ 请写成地道美区爆款：",
          "title: \"Women's Elegant Square Neck Ruched Blouse, Lightweight Puff Sleeve Casual Dressy Top for Office & Date Night\"",
          "description: \"Effortlessly elevate your everyday wardrobe with this flattering square-neck blouse designed for easy day-to-night styling.\\n• Romantic square neckline with soft ruched front detailing\\n• Voluminous puff sleeves with a relaxed, breathable drape\\n• Pairs seamlessly with high-waisted jeans, skirts, or tailored trousers\\n• Available in black and ivory across S-XL\"",
        ].join("\n")
      : getWomenShoesSeoProfile("fluffy_slippers").fewShotExample;
  const cleanedSourceTitle = cleanSourceTitleSeasonalNoise(evidence.sourceTitle);

  return [
    "你是 SHEIN US（北美站）资深母语级电商文案专家，负责撰写让美国女性消费者觉得像本土品牌原生的商品文案，彻底摆脱 1688 中文逐字翻译感。",
    `目标平台：${evidence.platform}`,
    "",
    "【第一事实依据：图片视觉买手简报（优先以此为核心重构产品定位，不要被 1688 杂乱标题带偏）】",
    ...(brief?.productPositioning ? [`单品视觉定位：${brief.productPositioning}`] : []),
    ...(brief?.silhouetteAndDetails?.length ? [`外观与构造细节：${brief.silhouetteAndDetails.join("; ")}`] : []),
    ...(!shoesProfile && brief?.wearingOccasions?.length ? [`图片呈现穿着场景：${brief.wearingOccasions.join(", ")}`] : []),
    ...(evidence.visualTags?.length ? [`视觉款式标签：${evidence.visualTags.join(", ")}`] : []),
    "",
    "【来源类目与规格线索】",
    `来源类目：${evidence.sourceCategoryPath?.join(" > ") || evidence.sourceCategoryName || "（缺失）"}`,
    `内部标准类目：${evidence.standardCategoryId ?? "（未识别）"}`,
    ...(evidence.sourceParameters.length
      ? [`来源参数：${evidence.sourceParameters.map((item) => `${item.name}=${item.value}`).join("；")}`]
      : []),
    ...(evidence.variantValues.length ? [`可选颜色/尺码规格：${evidence.variantValues.join("、")}`] : []),
    ...(shoesProfile ? [
      "",
      "【女鞋事实核对】鞋头、跟型与相对跟高、筒高、闭合方式、装饰、细分鞋型和主色，以同款对应色款的清晰实拍为准。与 1688 标题、类目或参数冲突时，丢弃冲突值。图中无法判断的外观细节省略。",
      "精确尺寸、内里或鞋底材质、防滑和防水等，只采用已核验的对应规格。纹路和材质外观只能描述可见特征。多色款共用标题时用共有卖点，单色款可写实拍确认的主色。",
      `【SHEIN US 女鞋选词参考（子类目：${shoesProfile.label}）】`,
      "标题与搜索关键词（searchKeywords）都以热门搜索为主。先按已核验的商品事实和子类目筛选，再优先采用贴合商品的热门搜索词。候选词与商品的匹配程度和搜索热度都相近时，才参考飙升榜。热门榜没有贴切词时，用准确的鞋型和属性词。",
      `热门搜索词（Popular Searches，主要选词来源）：${shoesProfile.popularSearchTerms.join(", ")}`,
      `飙升搜索词（Fast-Growing Searches，仅供趋势参考）：${shoesProfile.fastGrowingTerms.join(", ")}`,
      ...(confirmedHotColors.length
        ? [`供选词的颜色（仅用于匹配已核验颜色及当前文案范围）：${confirmedHotColors.join(", ")}`]
        : []),
    ] : []),
    ...(broochesProfile ? [
      "",
      "【女士胸针事实核对】主造型母题、电镀色调、装饰工艺（仿珍珠/水钻/滴油珐琅/布艺/金属）及扣针结构以清晰实拍为准；与 1688 标题冲突时以实拍为准。",
      "未核验贵金属或天然宝石成分时，严禁写 Real Pearl / Freshwater Pearl / 18K Gold / Solid Gold / 925 Sterling Silver / Real Diamond，统一用 Faux Pearl / Gold-Tone / Silver-Tone / Rhinestone / Enamel / Alloy。",
      `【SHEIN US 女士胸针选词参考（子类目：${broochesProfile.label}）】`,
      `热门搜索词（Popular Searches，主要选词来源）：${broochesProfile.popularSearchTerms.join(", ")}`,
      `飙升搜索词（Fast-Growing Searches，仅供趋势参考）：${broochesProfile.fastGrowingTerms.join(", ")}`,
    ] : []),
    "",
    "【次级背景：1688 来源原标题（用于了解供应商的商品定位，规格和性能以核验后的对应参数为准）】",
    `1688 原标题：${cleanedSourceTitle || "（缺失）"}`,
    ...(brief?.misleadingSourceTerms?.length
      ? [`视觉已标出与实拍图不符或应丢弃的来源杂讯词（严禁写入文案）：${brief.misleadingSourceTerms.join("、")}`]
      : []),
    "",
    "爆款英文标题规范（单行标题）：",
    `1. 按自然美式短语组织：${titleFormula}。`,
    ...(shoesProfile ? [
      `2. 去掉首尾空白后目标长度 ${targetDraftCopyTitleMinLength}-${targetDraftCopyTitleMaxLength} 个字符（硬上限 ${maxDraftCopyTitleLength}，对照 SHEIN US TOP 200 中位数 137 字符）。前两段已完整覆盖核心卖点与同义大词时允许直接 2 段收尾，严禁为了凑满 ${targetDraftCopyTitleMinLength} 字符硬加 Fall & Winter 等季节尾标。全标题优先覆盖 2–3 个醒目的已核验结构或装饰卖点；前 60 字符内放最准确的细分鞋型和最强卖点。Women's 后严禁放 Stylish、Fashionable、Trendy、Cute 等零搜索空词，直接放颜色、标准外观材质词（如 Faux Suede、Faux Leather、Patent、Faux Fur、Mesh、Braided，严禁写 Sueded Texture / Glossy Surface）和核心版型卖点。证据支持时优先用 Riding Boots、Chelsea Boots、Mary Janes 或 Slingback Pumps。`,
      "3. 标题采用 2–3 段自然逗号结构（最多 2 个逗号）：第一段（前 55–65 字符）锁人群 + 核心视觉卖点 + 细分主品类词；第二段必须包含贴合实物的同义品类大词（如 Riding Boots / Mid-Calf Boots 配 Tall Boots / Flat Boots、Slides 配 House Slippers、Mary Janes 配 Ballet Flats、Pumps 配 Kitten Heels）以及鞋头/跟型/闭合等剩余具体构造（闭合用 Pull-On、Back Lace-Up、Back Tie、Side Zip、Slip-On 等地道词，不用 Tie Closure）；第三段（仅在有额外依据时可选）优先按鞋款气质匹配风格或具体穿着场景（如 Goth Punk Streetwear、Date Night & Office Wear、Country Concert、Balletcore、Y2K、Vacationcore）或已核验版型词（如 Wide Calf），仅当实拍或已核验参数明确体现加绒、毛绒、雪地靴等保暖特征时才可使用 Fall & Winter / Winter。前两段已完整或缺少补充依据时直接 2 段收尾。标题和关键词禁用 Casual Outings、Everyday Styling、Fashionable Wear、Daily Outfits 等泛化填充词，避免连续 12 个以上孤立词堆砌。",
      "4. 标题、描述和关键词的材质场景按整鞋判断：毛绒/仿毛鞋款避开 Summer / Beach / Pool / Shower / Waterproof / Quick-Dry；雪地靴/加绒靴避开 Summer / Beach / Breathable Mesh / Sandals；细高跟/晚宴鞋避开 Walking / Running / Hiking / Beach / Home Slippers；EVA/PVC/Rubber 凉拖及浴室拖避开 Warm / Winter / Plush / Fleece / Cozy / Faux Fur；露趾或细带凉鞋避开 Winter / Snow。橡胶外底本身不代表塑胶凉拖。",
      "5. 核心品类词禁止重复：标题中已出现具体鞋类主词（Slippers / Slides / Sandals / Loafers / Boots / Heels / Sneakers / Flats / Mules / Clogs）时，严禁再在末尾拼接泛词 Shoes。",
      "6. 承诺型卖点要有对应规格：Plus Size 需要已核验的扩展尺码，Wide Calf 需要加宽筒围证据，Non-Slip / Waterproof / Genuine Leather 需要已核验的来源参数。实拍明确的厚底坡跟（platform wedge）按外观写，无法确认的跟型和材质省略。",
      "7. 绝对禁用中式直译词、营销水词与侵权词：严禁出现 Home Shoes、Outdoor Wear Slippers、Waterproof Platform、Big Size、All-Match、Fairy Style、British Style、Height Increasing、Martin Boots、2026 New、Cross-Border、For Women Girls、Hot Sale、Clearance，以及 UGG、Crocs、Hello Kitty、Harry Potter、CUCCOO、MOTF、Red Bottom Heels 等品牌/IP/商标风险词。",
    ] : broochesProfile ? [
      `2. 去掉首尾空白后目标长度为 ${targetDraftCopyTitleMinLength}-${targetDraftCopyTitleMaxLength} 个字符（硬上限 ${maxDraftCopyTitleLength}），前 60 个字符内放核心造型母题、外观材质词（Faux Pearl / Rhinestone / Enamel）和 Brooch Pin / Lapel Pin 主词。`,
      "3. 标题最多使用 2 个自然逗号，避免 12 个以上孤立词平铺；同一标题中 Brooch 不得重复 3 次及以上，可搭配 Lapel Pin / Corsage Pin / Scarf Clip 等同义词。",
      "4. 材质合规红线：未核验贵金属或天然宝石成分时，严禁写 Real Pearl / Freshwater Pearl / 18K Gold / Solid Gold / 925 Sterling Silver / Real Diamond，统一用 Faux Pearl / Gold-Tone / Silver-Tone / Rhinestone / Alloy。",
      "5. 严禁中式直译词与饰品 IP 风险词：禁止 Anti-Exposure、Niche Luxury、Light Luxury、High-End、Temperament、All-Match、Korean Version、Ins Style、2026 New、Cross-Border，以及 Chanel、Dior、Gucci、Van Cleef、Cartier、Tiffany、Swarovski、Vivienne Westwood、Hello Kitty 等品牌/IP 词。",
    ] : [
      `2. 去掉首尾空白后目标长度为 ${targetDraftCopyTitleMinLength}-${targetDraftCopyTitleMaxLength} 个字符（硬上限 ${maxDraftCopyTitleLength}），前 60 个字符内放核心视觉特征和品类主词。`,
      "3. 用自然短语组织标题，避免 12 个以上孤立词平铺或多个逗号碎片堆砌。",
      "4. 绝对禁用中式直译词、营销水词与侵权词：严禁出现 All-Match、Temperament、2026 New、Cross-Border、For Women Girls、Hot Sale、Clearance 及任何品牌/IP/商标风险词。",
    ]),
    "",
    "爆款英文描述规范（欧美消费种草型短段落 + 要点列表）：",
    "1. 开头用 1-2 句自然的美式英文 Hook，内容以已核实的款式、材质和用途为准。",
    ...(shoesProfile ? [
      brief?.occasionSuggestion
        ? "2. 写 3 条以 `• ` 开头的简洁商品要点。系统另加一条有实拍依据的适用场合、环境或气候。正文写外观、构造和已确认规格，避免重复使用场景和添加衣物搭配。"
        : "2. 写 3-4 条以 `• ` 开头的简洁要点，覆盖外观、构造及已确认规格。当前缺少使用场景的实拍依据，省略具体场合、环境、气候和衣物搭配。",
    ] : [
      "2. 写 3-4 条以 `• ` 开头的简洁要点，覆盖外观与构造、符合证据的穿着场景和已确认规格。",
    ]),
    "3. 不加说明书小标题或独立关键词列表。不写供应链物流或货号信息（ships within 4-7 days / Zhejiang / Taizhou / China / item number）。英文连字符前后不要留空格（如 slip-on）。",
    ...(shoesProfile ? [
      "平台属性另由属性流程按目标类目有效枚举填报。文案沿用同一份已核验的商品事实，无法核验的属性省略并留待复核。",
      "输出前自查：细分鞋型和最强卖点在标题前 60 字符；画面有 2–3 个可用卖点时已覆盖；后半段没有填充词；标题、关键词和描述的鞋型、颜色、材质和用途一致。",
    ] : []),
    "",
    `搜索关键词规范（searchKeywords，8-${maxSearchKeywordsCount} 条，按 2:3:4 结构配比）：`,
    broochesProfile
      ? "输出 8-10 条去重、纯小写、贴合美区买家真实搜索习惯的英文短语：2 条核心胸针大词组合 + 3 条造型母题/材质/电镀色修饰词组合（faux pearl / rhinestone / enamel / gold tone）+ 3-5 条穿搭或送礼场景长尾词（for blazer / coat / scarf / wedding gift）；不含品牌词与未核验贵金属词。"
      : "输出 8-10 条去重、纯小写、贴合美区买家真实搜索习惯的英文短语：2 条核心品类大词组合 + 3 条精准属性修饰词组合（鞋头/跟型/闭合/颜色）+ 3-5 条场景或风格长尾词；不含品牌词，严禁促销词（clearance）、中式机翻词、年份水词、发货时间或产地。",
    "",
    fewShotExample,
    ...(correctiveFeedback ? ["", `请务必修正上一版存在的问题：${correctiveFeedback}`] : []),
    "",
    "严格只输出 JSON，不要输出其他文字：",
    '{"title":"<英文标题>","description":"<英文描述>","searchKeywords":["<关键词1>","<关键词2>"]}',
  ].join("\n");
}

const calqueCheckers: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bhome shoes\b/i, reason: "使用了中式直译词 home shoes（应使用 house slippers / indoor slides）" },
  { pattern: /\boutdoor wear slippers\b/i, reason: "使用了中式直译词 outdoor wear slippers（应使用 indoor outdoor slides）" },
  { pattern: /\bwaterproof platform\b/i, reason: "使用了中式直译词 waterproof platform（应使用 platform sole）" },
  { pattern: /\bbig size\b/i, reason: "使用了中式直译词 big size（如确有大码规格请使用 extended sizes，否则删除）" },
  { pattern: /\bfor women girls\b/i, reason: "使用了中式拼接词 for women girls" },
  { pattern: /\b20\d{2}\s+new\b/i, reason: "夹杂了 1688 年份水词" },
  { pattern: /\bcross[- ]?border\b/i, reason: "夹杂了跨境供应链词 cross-border" },
  { pattern: /\bships within\b/i, reason: "泄露了发货天数 ships within" },
  { pattern: /\bslip\s+-\s+on\b/i, reason: "英文连字符前后有多余空格（应写 slip-on）" },
];

const fluffyMaterialPattern = /\b(?:fluffy|faux\s+fur|fuzzy|plush|furry|fleece|shearling)\b|毛绒|毛毛|绒面/i;
const conflictingBeachSummerPattern = /\b(?:summer|beach|pool|shower|waterproof|quick[- ]dry)\b/i;
const specificFootwearTermPattern = /\b(?:slippers?|slides?|sandals?|loafers?|boots?|heels?|sneakers?|pumps?|flats?|mules?|clogs?)\b/i;
const genericShoesTermPattern = /\bshoes\b/i;
const plusSizeTermPattern = /\bplus\s+size\b/i;
const confirmedPlusSizeEvidencePattern = /\b(?:4[2-9]|50|us\s*1[0-5]|1[0-5]\s*us|xxl|2xl|3xl|4xl|5xl|plus\s*size)\b/i;

function hasConfirmedPlusSizeEvidence(evidence: DraftCopyEvidence): boolean {
  const confirmedSpecs = [
    ...evidence.variantValues,
    ...evidence.sourceParameters.map((item) => `${item.name} ${item.value}`),
  ].join(" ");
  return confirmedPlusSizeEvidencePattern.test(confirmedSpecs);
}

export function inspectDraftCopyNaturalness(
  copy: {
    title: string;
    description: string;
    searchKeywords: string[];
  },
  evidence?: DraftCopyEvidence,
): string[] {
  const issues: string[] = [];
  const scope = evidence ? detectCopyCategoryScope(evidence) : undefined;
  const combined = `${copy.title}\n${copy.description}\n${copy.searchKeywords.join(", ")}`;
  for (const checker of calqueCheckers) {
    if (checker.pattern.test(combined)) {
      issues.push(checker.reason);
    }
  }
  const maxTitleCommas = 2;
  if (copy.title.split(",").length - 1 > maxTitleCommas) {
    issues.push(`标题最多使用 ${maxTitleCommas} 个自然逗号，请合并或删除多余片段`);
  }
  if (scope === "women_brooches") {
    const titleWords = copy.title.trim().split(/\s+/).filter(Boolean);
    if (titleWords.length >= 12 && !copy.title.includes(",") && !/\b(?:for|with|and|&|in)\b/i.test(copy.title)) {
      issues.push("标题无标点平铺堆砌了过多孤立词，请用自然短语组织造型和已核验的材质工艺");
    }
    issues.push(...inspectWomenBroochesSeoIssues(copy, evidence));
    return issues;
  }
  if (evidence && scope !== "women_shoes") {
    const titleWords = copy.title.trim().split(/\s+/).filter(Boolean);
    if (titleWords.length >= 12 && !copy.title.includes(",") && !/\b(?:for|with|and|&|in)\b/i.test(copy.title)) {
      issues.push("标题无标点平铺堆砌了过多孤立词，请用自然短语组织核心特征与规格");
    }
    return issues;
  }
  const evidenceContext = womenShoesVisualEvidence(evidence) || evidence?.sourceParameters
    .map(({ name, value }) => `${name} ${value}`).join(" ") || "";
  const isFluffyProduct = fluffyMaterialPattern.test(copy.title) || fluffyMaterialPattern.test(evidenceContext);
  if (isFluffyProduct && conflictingBeachSummerPattern.test(combined)) {
    issues.push("毛绒/仿毛款请移除 Summer / Beach / Pool / Shower / Waterproof / Quick-Dry 等冲突词，并按已核验的用途描述");
  }
  if (specificFootwearTermPattern.test(copy.title) && genericShoesTermPattern.test(copy.title)) {
    issues.push("标题已包含具体鞋类主词（如 Slippers / Slides / Sandals），请删除末尾冗余的泛词 Shoes");
  }
  if (evidence && plusSizeTermPattern.test(copy.title) && !hasConfirmedPlusSizeEvidence(evidence)) {
    issues.push("已确认的尺码规格中未见大码（EU 42+ / US 10+ / XXL+），请从标题中移除无证据的 Plus Size");
  }
  const titleWords = copy.title.trim().split(/\s+/).filter(Boolean);
  if (titleWords.length >= 12 && !copy.title.includes(",") && !/\b(?:for|with|and|&|in)\b/i.test(copy.title)) {
    issues.push("标题无标点平铺堆砌了过多孤立词，请用自然短语组织鞋型和已核验的规格");
  }
  issues.push(...inspectWomenShoesSeoIssues(copy, evidence));
  return issues;
}

function parseDraftCopy(payload: unknown): { title: string; description: string; searchKeywords: string[] } {
  const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> })
    ?.choices?.[0]?.message?.content;
  const rawText = typeof content === "string" ? content : "";
  const text = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) throw new DraftCopyAiError("The draft copy response was not JSON.", true, "invalid_json");
  let parsed: { title?: unknown; description?: unknown; searchKeywords?: unknown };
  try {
    parsed = JSON.parse(json) as { title?: unknown; description?: unknown; searchKeywords?: unknown };
  } catch {
    throw new DraftCopyAiError("The draft copy response could not be parsed.", true, "invalid_json");
  }
  if (typeof parsed.title !== "string" || typeof parsed.description !== "string") {
    throw new DraftCopyAiError(
      "The draft copy response is missing a title or a description.",
      true,
      "invalid_content",
    );
  }
  const title = parsed.title.trim();
  const description = parsed.description.trim();
  if (!title) throw new DraftCopyAiError("The generated title was empty.", true, "empty_title");
  if (!description) {
    throw new DraftCopyAiError("The generated description was empty.", true, "empty_description");
  }
  // 超长视为不合格并重试，绝不静默截断。
  if (draftCopyTitleLength(title) > maxDraftCopyTitleLength) {
    throw new DraftCopyAiError(
      `The generated title is longer than ${maxDraftCopyTitleLength} characters.`,
      true,
      "title_too_long",
    );
  }
  const searchKeywords = normalizeSearchKeywords(parsed.searchKeywords);
  if (!searchKeywords.length) {
    throw new DraftCopyAiError(
      "The draft copy response is missing valid search keywords.",
      true,
      "invalid_keywords",
    );
  }
  return { title, description, searchKeywords };
}

const sourceTitleYearSeasonNoisePattern =
  /(?<![A-Za-z0-9.])20\d{2}(?:\s*[-/]\s*20?\d{2})?\s*(?:年)?(?:\s*(?:早春|初秋|深秋|初冬|寒冬|盛夏|暖冬|春夏|秋冬|春秋|夏秋|冬春|四季|春季|夏季|秋季|冬季|春|夏|秋|冬))?(?:\s*(?:新款|新品|爆款|热卖|款|季))?/g;
const sourceTitleChineseSeasonNoisePattern =
  /(?:早春|初秋|深秋|初冬|寒冬|盛夏|暖冬|春夏|秋冬|春秋|夏秋|冬春|四季|春季|夏季|秋季|冬季|春款|夏款|秋款|冬款)(?:\s*(?:新款|新品|爆款|热卖|通用|款|季))*/g;
const sourceTitleEnglishSeasonNoisePattern =
  /\b(?:20\d{2}(?:\s*[-/]\s*20?\d{2})?(?:\s+new)?|(?:autumn|fall)\s*(?:&|and|\/|\s)+\s*winter)\b/gi;

function stripSeasonalPattern(text: string, pattern: RegExp): string {
  return text.replace(pattern, (match, ...args) => {
    const offset = args.at(-2) as number;
    const source = args.at(-1) as string;
    const prev = offset > 0 ? source[offset - 1] ?? "" : "";
    const next = source[offset + match.length] ?? "";
    return /[\u4e00-\u9fa5]/.test(prev) && /[\u4e00-\u9fa5]/.test(next) ? "" : " ";
  });
}

/**
 * 剥离 1688 原标题中的纯营销性年份与季节前缀，仅保留鞋型、材质与工艺信息，
 * 避免“秋冬新款”等噪声引导模型机械生成 Fall & Winter 尾标。
 */
export function cleanSourceTitleSeasonalNoise(sourceTitle: string): string {
  let cleaned = stripSeasonalPattern(sourceTitle, sourceTitleYearSeasonNoisePattern);
  cleaned = stripSeasonalPattern(cleaned, sourceTitleChineseSeasonNoisePattern);
  cleaned = stripSeasonalPattern(cleaned, sourceTitleEnglishSeasonNoisePattern);
  return cleaned
    .replaceAll(/\s+/g, " ")
    .replace(/^[ /|,;，、；-]+|[ /|,;，、；-]+$/g, "")
    .trim();
}

export function normalizeSearchKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const normalized = item.trim().replaceAll(/\s+/g, " ");
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    keywords.push(normalized);
    if (keywords.length >= maxSearchKeywordsCount) break;
  }
  return keywords;
}

async function postChatCompletion(
  config: DraftCopyAiConfig,
  fetchImpl: typeof fetch,
  body: unknown,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    throw new DraftCopyAiError(
      controller.signal.aborted
        ? "The draft copy provider timed out."
        : `The draft copy provider could not be reached: ${String(error)}`,
      true,
      controller.signal.aborted ? "timeout" : "unreachable",
    );
  }
  clearTimeout(timer);
  if (!response.ok) {
    // 401/403 是配置问题，重试和换模型都不会成功。
    const retryable = response.status !== 401 && response.status !== 403;
    throw new DraftCopyAiError(
      `The draft copy provider rejected the request with ${response.status}.`,
      retryable,
      retryable ? "provider_error" : "provider_unauthorized",
    );
  }
  try {
    return await response.json();
  } catch {
    throw new DraftCopyAiError("The draft copy response body could not be read.", true, "invalid_json");
  }
}
