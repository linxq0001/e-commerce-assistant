import type { DraftCopyEvidence } from "./draft-copy-ai.js";

export type WomenBroochesSubcategory =
  | "pearl_rhinestone"
  | "floral_bow"
  | "enamel_novelty"
  | "scarf_collar_pin"
  | "brooch_set";

export interface WomenBroochesSeoProfile {
  subcategory: WomenBroochesSubcategory;
  label: string;
  titleFormula: string;
  popularSearchTerms: string[];
  fastGrowingTerms: string[];
  fewShotExample: string;
}

const subCategoryProfiles: Record<WomenBroochesSubcategory, WomenBroochesSeoProfile> = {
  pearl_rhinestone: {
    subcategory: "pearl_rhinestone",
    label: "珍珠 / 水钻礼服胸针",
    titleFormula:
      "Women's + [主色调/造型亮点] + [Faux Pearl / Rhinestone] + [Brooch Pin / Lapel Pin], [适用穿搭场景短语]",
    popularSearchTerms: [
      "brooch",
      "brooches for women",
      "pearl brooch",
      "rhinestone brooch",
      "vintage brooch pin",
      "gold tone brooch",
      "lapel pin",
    ],
    fastGrowingTerms: [
      "wedding brooch pin",
      "faux pearl lapel pin",
      "statement crystal brooch",
      "formal dress brooch",
    ],
    fewShotExample: [
      "【SHEIN US 爆款对照示例（珍珠/水钻胸针）】",
      "❌ 切勿写成 1688 机翻堆词：\"Women's High-End Niche Luxury Real Pearl 18K Gold Diamond Brooch Anti-Exposure Accessory\"",
      "✅ 请写成地道美区爆款：",
      "title: \"Women's Vintage Faux Pearl & Rhinestone Brooch Pin, Gold-Tone Elegant Lapel Pin for Coats, Blazers & Dresses\"",
      "description: \"Elevate outerwear, blazers, and evening looks with this luminous faux pearl and rhinestone brooch pin.\\n• Glossy faux pearls paired with sparkling faceted rhinestones\\n• Smooth gold-tone alloy setting with a secure pin-back clasp\\n• Styles effortlessly on wool coats, suit lapels, scarves, or formal dresses\\n• Lightweight decorative statement piece ideal for gifting and special occasions\"",
    ].join("\n"),
  },
  floral_bow: {
    subcategory: "floral_bow",
    label: "花朵 / 山茶花 / 蝴蝶结胸针",
    titleFormula:
      "Women's + [风格/材质外观] + [Flower / Camellia / Bow] + [Brooch Pin / Corsage Pin], [穿搭或礼赠场景]",
    popularSearchTerms: [
      "flower brooch",
      "bow brooch",
      "camellia brooch",
      "corsage pin",
      "floral lapel pin",
      "ribbon bow pin",
      "women brooches",
    ],
    fastGrowingTerms: [
      "satin bow brooch",
      "fabric flower corsage",
      "coquette bow pin",
      "bridal floral brooch",
    ],
    fewShotExample: [
      "【SHEIN US 爆款对照示例（花朵/蝴蝶结胸针）】",
      "❌ 切勿写成 1688 机翻堆词：\"Women's Temperament All-Match Korean Version Flower Camellia Brooch Suit Coat Pin\"",
      "✅ 请写成地道美区爆款：",
      "title: \"Women's Satin Ribbon Bow Flower Brooch Pin, Delicate Faux Pearl Corsage Lapel Pin for Blazers & Dresses\"",
      "description: \"Bring a soft, feminine accent to tailored jackets and occasionwear with this sculpted floral bow brooch pin.\\n• Layered petal silhouette finished with a subtle faux pearl center\\n• Lightweight construction with a sturdy locking pin back\\n• Easy to clip onto blazers, cardigans, hats, scarves, or evening bags\\n• Thoughtful accent piece for weddings, brunches, and everyday dressing\"",
    ].join("\n"),
  },
  enamel_novelty: {
    subcategory: "enamel_novelty",
    label: "滴油 / 珐琅趣味胸针",
    titleFormula:
      "Women's + [主题造型/风格] + [Enamel] + [Brooch Pin / Lapel Pin], [穿搭或送礼场景]",
    popularSearchTerms: [
      "enamel pin",
      "cute brooch pin",
      "animal brooch",
      "butterfly brooch",
      "novelty lapel pin",
      "cartoon enamel pin",
      "aesthetic pins",
    ],
    fastGrowingTerms: [
      "y2k enamel pin",
      "botanical enamel brooch",
      "giftable lapel pin",
      "colorful butterfly pin",
    ],
    fewShotExample: [
      "【SHEIN US 爆款对照示例（滴油/珐琅胸针）】",
      "❌ 切勿写成 1688 机翻堆词：\"Ins Style Cute Drip Oil Animal Alloy Badge Brooch Bag Clothing Decoration\"",
      "✅ 请写成地道美区爆款：",
      "title: \"Women's Colorful Butterfly Enamel Brooch Pin, Whimsical Gold-Tone Lapel Pin for Jackets, Sweaters & Totes\"",
      "description: \"Add a playful pop of color to denim jackets, knitwear, and canvas totes with this glossy enamel brooch pin.\\n• Crisp enamel detailing framed in a smooth gold-tone alloy outline\\n• Compact, lightweight profile that sits flat on fabric\\n• Secure pin-back closure for worry-free everyday wear\\n• Charming decorative accent for casual outfits and thoughtful gifting\"",
    ].join("\n"),
  },
  scarf_collar_pin: {
    subcategory: "scarf_collar_pin",
    label: "丝巾扣 / 领针 / 扣针",
    titleFormula:
      "Women's + [外观材质/装饰亮点] + [Scarf Clip / Collar Pin / Brooch Pin], [实用固定与穿搭场景]",
    popularSearchTerms: [
      "scarf clip",
      "collar pin",
      "shawl pin",
      "cardigan clip",
      "safety pin brooch",
      "pearl collar pin",
      "sweater pin",
    ],
    fastGrowingTerms: [
      "silk scarf buckle",
      "faux pearl safety pin",
      "shawl clasp brooch",
      "minimalist collar brooch",
    ],
    fewShotExample: [
      "【SHEIN US 爆款对照示例（丝巾扣/领针/扣针）】",
      "❌ 切勿写成 1688 机翻堆词：\"Women's Anti-Exposure Collar Fixed Artifact Pearl Pin Cardigan Waist Tightener\"",
      "✅ 请写成地道美区爆款：",
      "title: \"Women's Faux Pearl Safety Pin Brooch, Minimalist Gold-Tone Collar & Cardigan Pin for Scarves & Sweaters\"",
      "description: \"Style scarves, shawls, and open-front cardigans neatly with this sleek faux pearl pin brooch.\\n• Elongated bar silhouette accented with smooth faux pearl end caps\\n• Polished gold-tone finish with a protective pin clasp\\n• Works nicely on shirt collars, draped scarves, knit cardigans, or waistlines\\n• Subtle, polished accessory for office wear and casual layering\"",
    ].join("\n"),
  },
  brooch_set: {
    subcategory: "brooch_set",
    label: "多件装 / 套装胸针",
    titleFormula:
      "[N]-Piece Women's + [造型主题/外观材质] + [Brooch Pin Set / Lapel Pin Set], [适用穿搭场景]",
    popularSearchTerms: [
      "brooch set",
      "brooch pins set",
      "pearl brooch set",
      "lapel pin set",
      "safety pin brooch set",
      "multi pack brooches",
    ],
    fastGrowingTerms: [
      "vintage brooch bundle",
      "mini enamel pin set",
      "gold tone brooch pack",
      "giftable brooch set",
    ],
    fewShotExample: [
      "【SHEIN US 爆款对照示例（套装胸针）】",
      "❌ 切勿写成 1688 机翻堆词：\"5pcs Set Light Luxury Anti-Exposure Pearl Brooch Sweater Waist Button Women\"",
      "✅ 请写成地道美区爆款：",
      "title: \"4-Piece Women's Faux Pearl & Rhinestone Brooch Pin Set, Assorted Gold-Tone Lapel Pins for Sweaters & Scarves\"",
      "description: \"Mix and match effortless polish across your wardrobe with this coordinated multi-piece brooch pin set.\\n• Includes assorted faux pearl and rhinestone pin styles for versatile layering\\n• Matching gold-tone alloy finishes with easy-to-use clasps\\n• Ideal for securing scarves, accenting cardigan fronts, or trimming blazers\\n• Great value bundle for everyday styling or sharing as a gift\"",
    ].join("\n"),
  },
};

const broochIpBlockTerms = [
  "chanel",
  "dior",
  "gucci",
  "hermes",
  "prada",
  "louis vuitton",
  "ysl",
  "saint laurent",
  "van cleef",
  "cartier",
  "tiffany",
  "bulgari",
  "bvlgari",
  "swarovski",
  "pandora",
  "vivienne westwood",
  "disney",
  "sanrio",
  "hello kitty",
] as const;

const broochCalqueCheckers: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\banti[- ]?exposure\b/i, reason: "使用了中式直译词 anti-exposure（应改写为 collar pin / cardigan pin / safety pin brooch）" },
  { pattern: /\bniche\s+luxury\b/i, reason: "使用了中式直译词 niche luxury（应改为 delicate / refined / understated）" },
  { pattern: /\blight\s+luxury\b/i, reason: "使用了中式直译词 light luxury（应改为 chic / elegant / polished）" },
  { pattern: /\bhigh[- ]?end\b/i, reason: "使用了营销水词 high-end，请改用具体外观与工艺词" },
  { pattern: /\btemperament\b/i, reason: "使用了中式直译词 temperament（应改为 graceful / elegant / refined）" },
  { pattern: /\ball[- ]?match\b/i, reason: "使用了中式直译词 all-match（应改为 versatile）" },
  { pattern: /\bkorean\s+version\b/i, reason: "使用了中式直译词 korean version" },
  { pattern: /\bins\s+style\b/i, reason: "使用了中式营销词 ins style" },
];

const preciousMaterialClaims: Array<{
  pattern: RegExp;
  evidencePattern: RegExp;
  reason: string;
}> = [
  {
    pattern: /\b(?:real|freshwater|natural|genuine)\s+pearls?\b/i,
    evidencePattern: /(?:天然珍珠|淡水珍珠|真珍珠|海水珍珠|freshwater\s+pearl|natural\s+pearl|genuine\s+pearl|real\s+pearl)/i,
    reason: "未核验真实珍珠成分，请使用 faux pearl",
  },
  {
    pattern: /\b(?:solid|18k|14k|24k|real|genuine)\s+gold\b/i,
    evidencePattern: /(?:足金|纯金|实心金|18k\s*金|14k\s*金|24k\s*金|solid\s+gold|18k\s+gold|14k\s+gold|24k\s+gold)/i,
    reason: "未核验黄金成分，请使用 gold-tone",
  },
  {
    pattern: /\b(?:925\s+sterling|sterling|pure|solid)\s+silver\b/i,
    evidencePattern: /(?:925\s*银|纯银|足银|925\s*sterling|sterling\s+silver|pure\s+silver)/i,
    reason: "未核验纯银成分，请使用 silver-tone",
  },
  {
    pattern: /\b(?:real|natural|genuine)\s+diamonds?\b/i,
    evidencePattern: /(?:真钻|天然钻石|real\s+diamond|natural\s+diamond|genuine\s+diamond)/i,
    reason: "未核验天然钻石成分，请使用 rhinestone",
  },
];

export function detectWomenBroochesSubcategory(evidence: DraftCopyEvidence): WomenBroochesSubcategory {
  const text = [
    evidence.visualBrief?.productPositioning ?? "",
    ...(evidence.visualTags ?? []),
    evidence.sourceCategoryName ?? "",
    evidence.sourceTitle,
  ].join(" ").toLowerCase();

  if (/\b(?:\d+\s*[- ]?(?:pcs?|piece|pack)|sets?|bundles?)\b|套装|多件套|组合|\d+件装/.test(text)) {
    return "brooch_set";
  }
  if (/\b(?:scarf\s*clip|scarf\s*pin|collar\s*pin|shawl\s*pin|cardigan\s*clip|safety\s*pin)\b|丝巾扣|领针|防走光|扣针|别针扣|披肩扣/.test(text)) {
    return "scarf_collar_pin";
  }
  if (/\b(?:enamel|acrylic|cartoon|animal|butterfly|bee|cat|bird|dragonfly|novelty)\b|滴油|珐琅|亚克力|卡通|动物|蝴蝶(?!结)|蜜蜂|蜻蜓/.test(text)) {
    return "enamel_novelty";
  }
  if (/\b(?:flower|floral|camellia|rose|tulip|bow|ribbon|corsage|fabric|satin)\b|花朵|山茶花|玫瑰|郁金香|蝴蝶结|丝带|胸花|布艺/.test(text)) {
    return "floral_bow";
  }
  return "pearl_rhinestone";
}

export function getWomenBroochesSeoProfile(subcategory: WomenBroochesSubcategory): WomenBroochesSeoProfile {
  return subCategoryProfiles[subcategory];
}

export function inspectWomenBroochesSeoIssues(
  copy: {
    title: string;
    description: string;
    searchKeywords: string[];
  },
  evidence?: DraftCopyEvidence,
): string[] {
  const issues: string[] = [];
  const combined = `${copy.title}\n${copy.description}\n${copy.searchKeywords.join(", ")}`;
  const confirmedSpecs = evidence
    ? [
        ...evidence.variantValues,
        ...evidence.sourceParameters.map((item) => `${item.name} ${item.value}`),
      ].join(" ")
    : "";

  for (const checker of broochCalqueCheckers) {
    if (checker.pattern.test(combined)) {
      issues.push(checker.reason);
    }
  }

  for (const claim of preciousMaterialClaims) {
    if (claim.pattern.test(combined) && !claim.evidencePattern.test(confirmedSpecs)) {
      issues.push(claim.reason);
    }
  }

  const lowerCombined = combined.toLowerCase();
  for (const brand of broochIpBlockTerms) {
    const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(lowerCombined)) {
      issues.push(`包含高风险品牌/饰品 IP 词 ${brand}，请删除`);
    }
  }

  const broochWordMatches = copy.title.match(/\bbrooch(?:es)?\b/gi) ?? [];
  if (broochWordMatches.length >= 3) {
    issues.push("标题中 Brooch 重复 3 次及以上，请用 Lapel Pin / Corsage Pin / Scarf Clip 等同义词替换");
  }

  return issues;
}
