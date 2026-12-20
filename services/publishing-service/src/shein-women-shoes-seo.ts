import type { DraftCopyEvidence } from "./draft-copy-ai.js";

export type WomenShoesSubcategory =
  | "fluffy_slippers"
  | "sandals_slides"
  | "flats_loafers"
  | "heels_pumps"
  | "boots"
  | "sneakers_clogs";

export interface WomenShoesSeoProfile {
  subcategory: WomenShoesSubcategory;
  label: string;
  titleFormula: string;
  popularSearchTerms: string[];
  fastGrowingTerms: string[];
  fewShotExample: string;
}

const subCategoryProfiles: Record<WomenShoesSubcategory, WomenShoesSeoProfile> = {
  fluffy_slippers: {
    subcategory: "fluffy_slippers",
    label: "毛绒拖鞋 / 居家厚底拖",
    titleFormula:
      "Women's + [主色/毛绒外观与最强卖点] + [Platform Slides/House Slippers], [鞋头/厚底构造 + 同义大词], [可选：前两段完整时直接 2 段收尾；或选 Indoor & Outdoor / Cozy Home Lounging / Y2K；仅加绒/雪地靴/保暖款可选 Fall & Winter]",
    popularSearchTerms: [
      "slippers",
      "slippers women",
      "house slippers",
      "fluffy slippers",
      "fuzzy slippers",
      "faux fur slides",
      "platform slides",
    ],
    fastGrowingTerms: [
      "cheetah print",
      "leopard print",
      "christmas gifts",
      "y2k fuzzy platform slides",
      "warm winter house slides",
    ],
    fewShotExample: [
      "【SHEIN US 爆款对照示例（毛绒拖/居家拖）】",
      "❌ 切勿写成 1688 机翻堆词：\"Women's Fluffy Open Toe Platform Slip-On Slippers Summer Beach Comfortable Non-Slip Plus Size Shoes\"",
      "✅ 请写成地道美区爆款：",
      "title: \"Women's Fluffy Faux Fur Platform Wedge Slides, Open-Toe Fuzzy House Slippers\"",
      "description: \"A fluffy wide strap tops these open-toe platform slides.\\n• Faux fur upper with an open-toe slip-on silhouette\\n• Plush footbed and chunky wedge sole\\n• Available in black and cream across confirmed women's sizes\"",
    ].join("\n"),
  },
  sandals_slides: {
    subcategory: "sandals_slides",
    label: "凉鞋 / 一字凉拖",
    titleFormula:
      "Women's + [主色/材质/最强卖点] + [Slide Sandals/Strappy Sandals/Espadrille Wedges], [鞋头/鞋带/跟型 + 同义大词], [可选：Summer / Beach Vacation]",
    popularSearchTerms: [
      "sandals",
      "sandals for women",
      "slides",
      "wedges",
      "flip flops",
      "black sandals",
      "white sandals",
      "gold sandals",
    ],
    fastGrowingTerms: [
      "platform sandals",
      "sandals for women vacation",
      "wedge heels",
      "black sandals for women",
      "white sandals for women",
      "brown sandals",
    ],
    fewShotExample: [
      "【SHEIN US 爆款对照示例（凉鞋/凉拖）】",
      "❌ 切勿写成 1688 机翻堆词：\"Women's 2026 New Summer Beach Flat Sandals Roman Shoes Fashion Outdoor Wear Slippers\"",
      "✅ 请写成地道美区爆款：",
      "title: \"Women's Braided Square-Toe Slide Sandals, Crisscross Strap Flat Sandals\"",
      "description: \"A braided crisscross strap gives these flat sandals a textured finish.\\n• Woven strap with a square toe\\n• Flat sole with a slip-on profile\\n• Available in white and brown across confirmed women's sizes\"",
    ].join("\n"),
  },
  flats_loafers: {
    subcategory: "flats_loafers",
    label: "乐福鞋 / 平底单鞋 / 玛丽珍",
    titleFormula:
      "Women's + [主色/工艺/最强卖点] + [Penny Loafers/Ballet Flats/Mary Janes], [鞋头/鞋底/闭合 + 同义大词], [可选：Office / Daily Wear / Balletcore]",
    popularSearchTerms: [
      "flats",
      "ballet flats",
      "loafers",
      "mary jane flats",
      "dress shoes",
      "black flats",
      "red ballet flats",
    ],
    fastGrowingTerms: [
      "flats for women",
      "chunky lug sole loafers",
      "bow ballet flats",
      "pointed toe office flats",
      "preppy penny loafers",
    ],
    fewShotExample: [
      "【SHEIN US 爆款对照示例（乐福/平底单鞋）】",
      "❌ 切勿写成 1688 机翻堆词：\"Women's British Style Small Leather Shoes Thick Sole Loafers Student Flat Shoes All-Match\"",
      "✅ 请写成地道美区爆款：",
      "title: \"Women's Metal Buckle Penny Loafers, Slip-On Flats with Chunky Lug Soles\"",
      "description: \"A metal buckle and chunky lug sole define these penny loafers.\\n• Classic penny-loafer silhouette with a metal buckle strap\\n• Chunky lugged platform sole\\n• Available in black across confirmed women's sizes\"",
    ].join("\n"),
  },
  heels_pumps: {
    subcategory: "heels_pumps",
    label: "高跟鞋 / 穆勒鞋 / 晚宴鞋",
    titleFormula:
      "Women's + [主色/装饰/最强卖点] + [Slingback Pumps/Kitten Heel Mules/Block Heel Sandals], [鞋头/跟型/绑带 + 同义大词], [可选：Party / Wedding / Office]",
    popularSearchTerms: [
      "heels",
      "black heels",
      "heels for women",
      "burgundy heels",
      "gold heels",
      "white heels",
      "red heels",
      "kitten heels",
      "silver heels",
    ],
    fastGrowingTerms: [
      "blue heels",
      "red heels for women",
      "pink heels",
      "clear heels",
      "slingback kitten heels",
      "block heel wedding sandals",
    ],
    fewShotExample: [
      "【SHEIN US 爆款对照示例（高跟/浅口鞋）】",
      "❌ 切勿写成 1688 机翻堆词：\"Women's Sexy High Heel Shoes Fairy Style Rhinestone Stiletto Banquet Sandals Waterproof Platform\"",
      "✅ 请写成地道美区爆款：",
      "title: \"Women's Burgundy Rhinestone Bow Slingback Pumps, Pointed-Toe Kitten Heels\"",
      "description: \"A rhinestone bow accents these pointed-toe slingback pumps.\\n• Pointed toe with a rhinestone bow\\n• Low kitten heel and a slingback strap\\n• Available in burgundy and black across confirmed women's sizes\"",
    ].join("\n"),
  },
  boots: {
    subcategory: "boots",
    label: "靴子（及膝靴/短靴/骑士靴/毛绒靴/西部靴）",
    titleFormula:
      "Women's + [主色/材质/最强卖点] + [Riding Boots/Chelsea Boots/Combat Boots/Western Boots], [鞋头/跟型/筒高/闭合 + 同义大词], [可选：前两段已完整时直接 2 段收尾；或按鞋款气质选 Goth Punk Streetwear / Date Night & Office Wear / Country Concert；仅加绒/雪地靴/保暖款可选 Fall & Winter]",
    popularSearchTerms: [
      "boots",
      "boots for women",
      "black boots",
      "fur boots",
      "brown boots",
      "burgundy boots",
      "winter boots",
      "knee-high boots",
      "ankle boots",
    ],
    fastGrowingTerms: [
      "cowgirl boots women",
      "red boots for women",
      "black fur boots",
      "white fur boots",
      "white boots",
      "fur heels",
      "wide calf boots",
    ],
    fewShotExample: [
      "【SHEIN US 爆款对照示例（靴子）】",
      "❌ 切勿写成 1688 机翻堆词：\"Women's Autumn Winter Martin Boots Thick Bottom Short Boots Side Zipper Height Increasing Shoes\"",
      "✅ 普通骑士靴（2 段式直接以同义大词收尾，不硬加季节）：",
      "title: \"Women's Black Buckle Strap Riding Boots, Round-Toe Side-Zip Low Block Heel Tall Boots\"",
      "description: \"Two buckle straps accent these knee-high riding boots.\\n• Round toe and dual antique-tone buckle straps\\n• Full-length inside zipper and low block heel\\n• Available in black across confirmed women's sizes\"",
      "✅ 风格化短靴 / 西部靴对照示例（按鞋款气质匹配差异化尾标）：",
      "• 细跟短靴 title: \"Women's Black Pointed-Toe Stiletto Ankle Boots, Side-Zip Low-Calf Dress Booties, Date Night & Office Wear\"",
      "• 西部靴 title: \"Women's Brown Embroidered Western Cowgirl Boots, Almond-Toe Pull-On Mid-Calf Boots, Country Concert\"",
    ].join("\n"),
  },
  sneakers_clogs: {
    subcategory: "sneakers_clogs",
    label: "运动鞋 / 厚底老爹鞋 / 洞洞鞋 / 涉水鞋",
    titleFormula:
      "Women's + [主色/材质/最强卖点] + [Platform Sneakers/Lace-Up Trainers/Garden Clogs/Water Shoes], [鞋底/闭合/网面 + 同义大词], [可选：Walking / Travel / Y2K]",
    popularSearchTerms: [
      "sneakers",
      "sneakers for women",
      "clogs",
      "clogs for women",
      "white sneakers",
      "platform sneakers",
      "toe shoes",
      "water shoes",
    ],
    fastGrowingTerms: [
      "y2k chunky sneakers",
      "tennis shoes women",
      "rain boots for women",
      "breathable mesh walking sneakers",
      "garden clogs",
    ],
    fewShotExample: [
      "【SHEIN US 爆款对照示例（运动/厚底/洞洞鞋）】",
      "❌ 切勿写成 1688 机翻堆词：\"Women's 2026 New Breathable Dad Shoes Sports Running Shoes Thick Sole Casual Sneakers Hot Sale\"",
      "✅ 请写成地道美区爆款：",
      "title: \"Women's Chunky Platform Lace-Up Sneakers, Colorblock Mesh Low-Top Trainers\"",
      "description: \"Colorblock mesh and a sculpted platform define these lace-up sneakers.\\n• Paneled mesh upper with lace-up closure\\n• Sculpted chunky platform sole\\n• Available in white across confirmed women's sizes\"",
    ].join("\n"),
  },
};

export function detectWomenShoesSubcategory(evidence: DraftCopyEvidence): WomenShoesSubcategory {
  const sourceCategory = [
    evidence.standardCategoryId ?? "",
    evidence.sourceCategoryPath?.join(" ") ?? "",
    evidence.sourceCategoryName ?? "",
  ].join(" ");

  const matchSubcategory = (text: string): WomenShoesSubcategory | undefined => {
    if (/靴|boot|bootie|chelsea|cowgirl|western|雪地靴|马丁靴|骑士靴|过膝靴|短靴|雨靴/i.test(text)) {
      return "boots";
    }
    if (/(?:毛绒|毛毛|绒毛|棉拖|居家拖|fluffy|faux\s+fur|fuzzy|plush|fleece).*(?:拖|slipper|slide)|(?:slipper|拖鞋).*(?:毛绒|毛毛|绒毛|fluffy|faux\s+fur|fuzzy|plush|fleece)|home\s+slipper|house\s+slipper|家居拖/i.test(text)) {
      return "fluffy_slippers";
    }
    if (/高跟|浅口|细跟|猫跟|穆勒|晚宴|pump|stiletto|kitten\s+heel|slingback|heeled\s+sandal|mule|block\s+heel.*sandal/i.test(text)) {
      return "heels_pumps";
    }
    if (moldedSlidePattern.test(text) || /凉鞋|凉拖|人字拖|沙滩|sandal|flip[- ]?flop|espadrille/i.test(text)) {
      return "sandals_slides";
    }
    if (/乐福|平底鞋|芭蕾|玛丽珍|单鞋|豆豆鞋|loafer|ballet|mary[\s-]+jane|\bflats\b|moccasin|oxford/i.test(text)) {
      return "flats_loafers";
    }
    if (/运动|老爹鞋|板鞋|帆布|训练|涉水|洞洞鞋|sneaker|trainer|running|clog|water\s+shoe|toe\s+shoe|canvas|tennis\s+shoe/i.test(text)) {
      return "sneakers_clogs";
    }
    if (/拖鞋|slipper|slide/i.test(text)) {
      return "fluffy_slippers";
    }
    return undefined;
  };

  return matchSubcategory(evidence.visualBrief?.productPositioning ?? "")
    ?? matchSubcategory(womenShoesVisualEvidence(evidence).replaceAll("\n", " "))
    ?? matchSubcategory(sourceCategory)
    ?? matchSubcategory(evidence.sourceTitle)
    ?? "flats_loafers";
}

export function womenShoesVisualEvidence(evidence?: DraftCopyEvidence): string {
  return [
    evidence?.visualBrief?.productPositioning,
    ...(evidence?.visualBrief?.silhouetteAndDetails ?? []),
    ...(evidence?.visualTags ?? []),
  ].filter(Boolean).join("\n");
}

export function getWomenShoesSeoProfile(subcategory: WomenShoesSubcategory): WomenShoesSeoProfile {
  return subCategoryProfiles[subcategory];
}

const hotColorMatchers: Array<{ label: string; pattern: RegExp }> = [
  { label: "Black", pattern: /\bblack\b|黑色|纯黑|黑/i },
  { label: "Brown", pattern: /\bbrown\b|\bcoffee\b|\bcamel\b|\bchocolate\b|\btan\b|棕色|咖色|焦糖|卡其|驼色/i },
  { label: "Burgundy", pattern: /\bburgundy\b|\bwine\s*red\b|\bmaroon\b|酒红|勃艮第|枣红/i },
  { label: "Gold", pattern: /\bgold\b|\bgolden\b|\bchampagne\b|金色|香槟金/i },
  { label: "White", pattern: /\bwhite\b|\bivory\b|\bcream\b|\bbeige\b|白色|米白|奶白|杏色/i },
  { label: "Red", pattern: /\bred\b|(?<!酒|玫|枣|粉|橘|桔)红色|大红|正红/i },
  { label: "Silver", pattern: /\bsilver\b|\bmetallic\b|银色/i },
  { label: "Pink", pattern: /\bpink\b|\bblush\b|\brose\b|粉色|玫红/i },
];

export function extractConfirmedHotColors(evidence: DraftCopyEvidence): string[] {
  const labelsIn = (text: string) => hotColorMatchers
    .filter(({ pattern }) => pattern.test(text)).map(({ label }) => label);
  const primaryColors = [...womenShoesVisualEvidence(evidence).matchAll(/^\s*(?:primary colou?r|主色)\s*[:：]\s*(.+)$/gim)];
  if (primaryColors.length) return labelsIn(primaryColors.map((match) => match[1]).join(" ")).slice(0, 3);
  const variantColors = labelsIn(evidence.variantValues.join(" "));
  if (variantColors.length) return variantColors.slice(0, 3);
  return labelsIn(evidence.sourceParameters
    .filter(({ name }) => /^(?:商品颜色|主色|颜色|colou?r)$/i.test(name.trim()))
    .map(({ value }) => value).join(" ")).slice(0, 3);
}

const prohibitedSearchRankAndCalqueCheckers: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\buggs?\b/i, reason: "包含品牌侵权词 UGG（请改写为中性款式词如 mini platform fleece boots）" },
  { pattern: /\bcrocs\b/i, reason: "包含品牌侵权词 Crocs（请改写为中性词如 garden clogs）" },
  { pattern: /\bhello\s+kitty\b/i, reason: "包含 IP 侵权词 Hello Kitty，严禁写入文案" },
  { pattern: /\bharry\s+potter\b/i, reason: "包含 IP 侵权词 Harry Potter，严禁写入文案" },
  { pattern: /\b(?:cuccoo|motf)\b/i, reason: "包含平台自有品牌词 CUCCOO/MOTF，严禁写入文案" },
  { pattern: /\bred\s+bottom\s+heels?\b/i, reason: "包含红底鞋商标风险词 red bottom heels，严禁写入文案" },
  { pattern: /\bclearance\b/i, reason: "包含促销词 clearance，严禁写入商品标题或描述" },
  { pattern: /\bnasty\s+heels?\b/i, reason: "包含低俗风险词 nasty heel，严禁写入文案" },
  { pattern: /\ball[- ]match\b/i, reason: "使用了中式直译词 all-match（应使用 everyday / versatile / easy-to-style）" },
  { pattern: /\b(?:fairy|british|ins)\s+style\b/i, reason: "使用了中式风格直译词（请改为地道美式风格词如 coquette / preppy / chic）" },
  { pattern: /\bheight\s+increasing\b/i, reason: "使用了中式直译词 height increasing（请使用 platform / wedge / chunky heel）" },
  { pattern: /\bmartin\s+boots?\b/i, reason: "使用了中式直译词 Martin boots（应使用 combat boots / lace-up ankle boots）" },
];

const snowBootPattern = /\b(?:snow\s+boots?|fleece[- ]lined\s+boots?)\b|雪地靴|加绒靴/i;
const titleSeasonalWinterPattern = /\b(?:fall\s*(?:&|and|\/)\s*winter|autumn\s*(?:&|and|\/)\s*winter|winter)\b/i;
const thermalWarmthFeaturePattern = /\b(?:fleece|faux[- ]fur|fur[- ]lined|fluffy|fuzzy|plush|thermal|shearling|sherpa|wool[- ]lined|warm[- ]lined)\b|加绒|毛绒|绒毛|毛毛|羊羔毛|人造毛|短毛绒|雪地靴|棉靴|棉拖|保暖/i;
const negatedThermalValuePattern = /(?:不加绒|无加绒|非加绒|不带绒|无绒|单里|薄款)/i;
const summerMeshConflictPattern = /\b(?:summer|beach|breathable\s+mesh|sandals?)\b/i;
const eveningStilettoPattern = /\b(?:stiletto|rhinestone.*heels?|evening\s+pumps?)\b|细高跟|晚宴高跟/i;
const casualSportConflictPattern = /\b(?:walking|running|hiking|beach|home\s+slippers?)\b/i;
const moldedSlidePattern = /\b(?:shower[- ]+slides?|bathroom[- ]+slippers?|(?:eva|pvc|rubber)[- ]+(?:(?:foam|molded|platform|shower)[- ]+)*slides?)\b|浴室拖|澡堂拖|(?:EVA|PVC|橡胶)(?:一字)?凉?拖/i;
const warmWinterConflictPattern = /\b(?:warm|winter|plush|fleece|cozy|faux\s+fur)\b/i;
const openToeSandalPattern = /\b(?:open[- ]toe(?:d)?|strappy|thin[- ]strap)[- ]+(?:(?:flat|heeled|slide|wedge|platform)[- ]+)*sandals?\b|(?:露趾|细带)凉鞋/i;
const winterSnowPattern = /\b(?:winter|snow)\b/i;
const genericTitlePhrasePattern = /\b(?:casual[- ]+outings?|everyday[- ]+styling|fashionable[- ]+wear|daily[- ]+outfits?)\b/i;
const emptyTitleLeadInPattern = /^women(?:'s|s)?\s+(?:stylish|fashionable|trendy|cute|nice|popular)\b/i;
const awkwardSurfaceOrClosurePattern = /\b(?:sueded?\s+texture|glossy\s+surface|woven\s+texture|tie\s+closure)\b/i;
const footwearSegmentNounPattern = /\b(?:boots?|booties|sandals?|slippers?|slides?|flip[- ]?flops?|heels|pumps?|flats|loafers?|mules?|clogs?|sneakers?|trainers?|mary[- ]?janes?|shoes|footwear)\b/i;

// Only check mutually exclusive values that the visual brief identifies unambiguously.
const exclusiveVisualFeatures = [
  { field: "鞋头形状", values: [
    { label: "Almond Toe", pattern: /\balmond(?:[- ](?:shaped|round))?[- ]toe(?:d)?\b|杏仁(?:圆)?头/i },
    { label: "Square Toe", pattern: /\bsquare[- ]toe(?:d)?\b|方头/i },
    { label: "Round Toe", pattern: /(?<!almond[- ])\bround(?:ed)?[- ]toe(?:d)?\b|(?<!杏仁)圆头/i },
    { label: "Pointed Toe", pattern: /\bpoint(?:ed|y)[- ]toe(?:d)?\b|尖头/i },
  ] },
  { field: "露趾结构", values: [
    { label: "Open Toe", pattern: /\bopen[- ]toe(?:d)?\b|露趾/i },
    { label: "Closed Toe", pattern: /\bclosed[- ]toe(?:d)?\b|包头|闭趾/i },
  ] },
  { field: "跟型", values: [
    { label: "Block Heel", pattern: /\bblock[- ]heels?\b|粗跟|方跟/i },
    { label: "Kitten Heel", pattern: /\bkitten[- ]heels?\b|猫跟/i },
    { label: "Stiletto Heel", pattern: /\bstilettos?\b|细高跟/i },
    { label: "Wedge Heel", pattern: /\bwedge[- ](?:heels?|soles?)\b|\bplatform[- ]wedge\b|坡跟/i },
  ] },
  { field: "靴筒高度", values: [
    { label: "Ankle Boots", pattern: /\bankle[- ]boots?\b|及踝靴|踝靴/i },
    { label: "Knee-High Boots", pattern: /\bknee[- ]high\b|及膝/i },
    { label: "Over-the-Knee Boots", pattern: /\bover[- ]the[- ]knee\b|过膝/i },
    { label: "Mid-Calf Boots", pattern: /\bmid[- ]calf\b|中筒靴/i },
  ] },
];

const specificShoeTypes = [
  { label: "Riding Boots", pattern: /\briding[- ]boots?\b|骑士靴/i },
  { label: "Chelsea Boots", pattern: /\bchelsea[- ]boots?\b|切尔西靴/i },
  { label: "Mary Janes", pattern: /\bmary[- ]janes?\b|玛丽珍/i },
  { label: "Slingback Pumps", pattern: /\bslingback\b[^\n,]*\bpumps?\b|后空浅口鞋/i },
];

export function inspectWomenShoesSeoIssues(
  copy: { title: string; description: string; searchKeywords: string[] },
  evidence?: DraftCopyEvidence,
): string[] {
  const issues: string[] = [];
  const combined = `${copy.title}\n${copy.description}\n${copy.searchKeywords.join(", ")}`;
  for (const checker of prohibitedSearchRankAndCalqueCheckers) {
    if (checker.pattern.test(combined)) {
      issues.push(checker.reason);
    }
  }

  const visualEvidence = womenShoesVisualEvidence(evidence);
  const evidenceContext = visualEvidence || evidence?.sourceParameters
    .map(({ name, value }) => `${name} ${value}`).join(" ") || "";
  const productContext = `${copy.title}\n${evidenceContext}`;
  const titleAndKeywords = `${copy.title}\n${copy.searchKeywords.join(", ")}`;

  if (genericTitlePhrasePattern.test(titleAndKeywords)) {
    issues.push("标题或关键词含泛化场景词（Casual Outings / Everyday Styling / Fashionable Wear / Daily Outfits），请删掉或改写为已核验的鞋型和规格");
  }
  if (emptyTitleLeadInPattern.test(copy.title.trim())) {
    issues.push("标题开头 Women's 后请勿使用 Stylish / Fashionable / Trendy 等空洞形容词，请直接放颜色、标准外观材质或核心构造卖点");
  }
  if (awkwardSurfaceOrClosurePattern.test(copy.title)) {
    issues.push("标题含非搜索习惯的生硬表述（如 Sueded Texture / Glossy Surface / Tie Closure），请改写为美区标准外观或闭合词（如 Faux Suede / Patent / Back Lace-Up / Pull-On）");
  }
  const titleSegments = copy.title.split(",").map((segment) => segment.trim()).filter(Boolean);
  if (titleSegments.length >= 2 && !footwearSegmentNounPattern.test(titleSegments[1]!)) {
    issues.push("标题第二段缺少贴合实物的同义鞋类大词（如 Tall Boots / Flat Boots / House Slippers / Ballet Flats / Kitten Heels），请勿只堆砌无名词的属性碎片");
  }
  if (/^\s*(?:keywords|search terms)\s*[:：]/im.test(copy.description)) {
    issues.push("描述中出现独立关键词列表，请改为自然句子和有商品事实的要点");
  }
  for (const { field, values } of exclusiveVisualFeatures) {
    const confirmed = values.filter(({ pattern }) => pattern.test(visualEvidence));
    if (confirmed.length !== 1) continue;
    if (values.some((value) => value !== confirmed[0] && value.pattern.test(combined))) {
      issues.push(`${field}与实拍冲突，请使用 ${confirmed[0]!.label} 或省略该细节`);
    }
  }
  const confirmedTypes = specificShoeTypes.filter(({ pattern }) => pattern.test(visualEvidence));
  if (confirmedTypes.length === 1 && !confirmedTypes[0]!.pattern.test([...copy.title].slice(0, 60).join(""))) {
    issues.push(`标题前 60 字符遗漏实拍确认的细分鞋型 ${confirmedTypes[0]!.label}`);
  }
  if (snowBootPattern.test(productContext) && summerMeshConflictPattern.test(combined)) {
    issues.push("雪地靴/加绒冬靴严禁使用 Summer / Beach / Breathable Mesh / Sandals 等冲突词");
  }
  if (eveningStilettoPattern.test(productContext) && casualSportConflictPattern.test(combined)) {
    issues.push("细高跟/晚宴鞋严禁使用 Walking / Running / Hiking / Beach / Home Slippers 等冲突场景词");
  }
  if (moldedSlidePattern.test(productContext) && warmWinterConflictPattern.test(combined)) {
    issues.push("EVA/PVC/Rubber 凉拖及浴室拖严禁使用 Warm / Winter / Plush / Fleece / Cozy / Faux Fur 等冲突词");
  }
  if (openToeSandalPattern.test(productContext) && winterSnowPattern.test(combined)) {
    issues.push("露趾或细带凉鞋严禁使用 Winter / Snow 等冲突场景词");
  }
  if (titleSeasonalWinterPattern.test(copy.title)) {
    const hasThermalEvidence = evidence
      ? hasConfirmedThermalWarmthEvidence(evidence, visualEvidence)
      : snowBootPattern.test(copy.title) || thermalWarmthFeaturePattern.test(copy.title);
    if (!hasThermalEvidence) {
      issues.push("实拍视觉与已核验参数未体现加绒、毛绒或雪地靴等保暖特征，请移除标题中的 Fall & Winter / Winter 季节尾标，前两段已完整时直接 2 段式收尾，或替换为贴合鞋款气质的场景/风格词（如 Date Night & Office Wear / Country Concert / Goth Punk Streetwear）");
    }
  }

  if (evidence) {
    const confirmedParams = [
      ...evidence.variantValues,
      ...evidence.sourceParameters.map((item) => `${item.name} ${item.value}`),
      evidence.visualBrief?.productPositioning ?? "",
      ...(evidence.visualBrief?.silhouetteAndDetails ?? []),
    ].join(" ");
    if (/\bwide\s+calf\b/i.test(copy.title) && !/\bwide\s+calf\b|加宽筒|胖脚|宽筒/i.test(confirmedParams)) {
      issues.push("已确认参数/视觉中未体现加宽靴筒，请从标题移除无证据的 Wide Calf");
    }
    const sourceValues = evidence.sourceParameters.map(({ value }) => value);
    if (/\bgenuine\s+leather\b/i.test(combined) && !sourceValues.some((value) => /^(?:genuine\s+leather|真皮|头层牛皮|牛皮)$/i.test(value.trim()))) {
      issues.push("来源参数未证实为真皮，请删除 Genuine Leather 或使用已有证据的材质");
    }
    if (/\b(?:waterproof|non[- ]slip|anti[- ]slip)\b/i.test(combined)) {
      const waterproof = /^(?:waterproof|防水)$/i;
      const nonSlip = /^(?:non[- ]slip|anti[- ]slip|防滑)$/i;
      const confirms = (pattern: RegExp) => evidence.sourceParameters.some(({ name, value }) =>
        pattern.test(value.trim()) || (pattern.test(name.trim()) && /^(?:yes|true|是|支持)$/i.test(value.trim())));
      if (/\bwaterproof\b/i.test(combined) && !confirms(waterproof)) {
        issues.push("来源规格未证实防水，请删除 Waterproof");
      }
      if (/\b(?:non[- ]slip|anti[- ]slip)\b/i.test(combined) && !confirms(nonSlip)) {
        issues.push("来源规格未证实防滑，请删除 Non-Slip / Anti-Slip，鞋底纹路可按实拍描述");
      }
    }
  }

  return issues;
}

function hasConfirmedThermalWarmthEvidence(
  evidence: DraftCopyEvidence,
  visualEvidence: string,
): boolean {
  if (snowBootPattern.test(visualEvidence) || thermalWarmthFeaturePattern.test(visualEvidence)) {
    return true;
  }
  if (evidence.variantValues.some((value) => snowBootPattern.test(value) || thermalWarmthFeaturePattern.test(value))) {
    return true;
  }
  return evidence.sourceParameters.some(({ name, value }) => {
    const trimmedValue = value.trim();
    if (!trimmedValue || negatedThermalValuePattern.test(trimmedValue)) return false;
    if (snowBootPattern.test(trimmedValue) || thermalWarmthFeaturePattern.test(trimmedValue)) {
      return true;
    }
    return (snowBootPattern.test(name) || thermalWarmthFeaturePattern.test(name))
      && /^(?:yes|true|是|有|支持|加绒)$/i.test(trimmedValue);
  });
}
