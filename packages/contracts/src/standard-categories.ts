import { z } from "zod";

export const standardCategoryIds = [
  "women-shoes",
  "women-shoes.pumps",
  "women-shoes.sandals",
  "women-shoes.slippers",
  "women-shoes.flats",
  "women-shoes.loafers",
  "women-shoes.boots",
  "women-shoes.sneakers",
  "women-apparel",
  "women-apparel.dresses",
  "women-apparel.tops",
  "women-apparel.blouses",
  "women-apparel.hoodies",
  "women-apparel.sweaters",
  "women-apparel.jackets",
  "women-apparel.coats",
  "women-apparel.suits",
  "women-apparel.pants",
  "women-apparel.jeans",
  "women-apparel.shorts",
  "women-apparel.skirts",
  "women-apparel.jumpsuits",
  "women-apparel.loungewear",
  "women-apparel.swimwear",
  "women-accessories",
  "women-accessories.brooches",
] as const;

export const standardCategoryIdSchema = z.enum(standardCategoryIds);
export type StandardCategoryId = z.infer<typeof standardCategoryIdSchema>;

export interface StandardCategoryDefinition {
  id: StandardCategoryId;
  label: string;
  labelEn: string;
  sourceAliases: string[];
  keyword: RegExp;
  excludedKeyword?: RegExp;
}

export const standardCategories: StandardCategoryDefinition[] = [
  {
    id: "women-shoes.pumps",
    label: "高跟鞋",
    labelEn: "Pumps",
    sourceAliases: ["高跟鞋", "细跟鞋", "粗跟鞋", "pumps", "high heels"],
    keyword: /(?:高跟鞋|细跟|粗跟|猫跟|pumps?|high[\s-]?heels?)/,
  },
  {
    id: "women-shoes.sandals",
    label: "凉鞋",
    labelEn: "Sandals",
    sourceAliases: ["凉鞋", "凉拖", "sandals"],
    keyword: /(?:凉鞋|sandals?|gladiator)/,
  },
  {
    id: "women-shoes.slippers",
    label: "拖鞋",
    labelEn: "Slippers",
    sourceAliases: [
      "拖鞋",
      "居家拖鞋",
      "毛毛拖鞋",
      "凉拖",
      "人字拖",
      "穆勒鞋",
      "slippers",
      "flip flops",
    ],
    keyword: /(?:拖鞋|凉拖|居家鞋|人字拖|穆勒|slippers?|flip[\s-]?flops?|mules?)/,
  },
  {
    id: "women-shoes.flats",
    label: "单鞋",
    labelEn: "Flats",
    sourceAliases: ["单鞋", "平底鞋", "浅口鞋", "flats"],
    keyword: /(?:单鞋|平底鞋|浅口|芭蕾舞鞋|flats?|ballet[\s-]?shoes?)/,
  },
  {
    id: "women-shoes.loafers",
    label: "乐福鞋",
    labelEn: "Loafers",
    sourceAliases: ["乐福鞋", "牛津鞋", "德比鞋", "loafers"],
    keyword: /(?:乐福|牛津鞋|德比鞋|loafers?|oxfords?)/,
  },
  {
    id: "women-shoes.boots",
    label: "靴子",
    labelEn: "Boots",
    sourceAliases: ["靴子", "短靴", "长靴", "马丁靴", "切尔西靴", "boots"],
    keyword: /(?:靴|boots?|booties?)/,
  },
  {
    id: "women-shoes.sneakers",
    label: "休闲运动鞋",
    labelEn: "Sneakers",
    sourceAliases: ["运动鞋", "休闲鞋", "帆布鞋", "板鞋", "老爹鞋", "sneakers"],
    keyword:
      /(?:运动鞋|休闲鞋|帆布鞋|板鞋|老爹鞋|小白鞋|sneakers?|trainers?|canvas[\s-]?shoes?)/,
  },
  {
    id: "women-apparel.dresses",
    label: "连衣裙",
    labelEn: "Dresses",
    sourceAliases: ["连衣裙", "吊带裙", "长裙", "礼服", "dress", "dresses"],
    keyword: /(?:连衣裙|吊带裙|长裙|礼服|晚装|dress(?:es)?|gown)/,
  },
  {
    id: "women-apparel.tops",
    label: "上衣",
    labelEn: "Tops",
    sourceAliases: ["上衣", "T恤", "体恤", "背心", "吊带衫", "罩衫", "tops", "t-shirt"],
    keyword: /(?:t恤|体恤|上衣|背心|吊带衫|罩衫|crop[\s-]?top|t[\s-]?shirt|tee|tops?)/,
  },
  {
    id: "women-apparel.blouses",
    label: "衬衫",
    labelEn: "Blouses",
    sourceAliases: ["衬衫", "雪纺衫", "衬衣", "blouse", "shirt"],
    keyword: /(?:衬衫|衬衣|雪纺衫|blouses?|shirts?)/,
  },
  {
    id: "women-apparel.hoodies",
    label: "卫衣",
    labelEn: "Hoodies & Sweatshirts",
    sourceAliases: ["卫衣", "连帽衫", "运动衫", "hoodie", "sweatshirt"],
    keyword: /(?:卫衣|连帽衫|连帽卫衣|运动衫|hoodies?|sweatshirts?)/,
  },
  {
    id: "women-apparel.sweaters",
    label: "针织衫",
    labelEn: "Sweaters & Knitwear",
    sourceAliases: ["毛衣", "针织衫", "开衫", "毛针织", "sweater", "cardigan", "knitwear"],
    keyword: /(?:毛衣|针织衫|开衫|针织开衫|毛针织|sweaters?|cardigans?|knitwear|knitted)/,
  },
  {
    id: "women-apparel.jackets",
    label: "外套",
    labelEn: "Jackets",
    sourceAliases: ["外套", "夹克", "皮衣", "牛仔外套", "jacket", "coats"],
    keyword: /(?:夹克|牛仔外套|皮衣|pu外套|jackets?|bomber)/,
  },
  {
    id: "women-apparel.coats",
    label: "大衣",
    labelEn: "Coats & Down Jackets",
    sourceAliases: ["大衣", "羽绒服", "棉服", "风衣", "派克服", "coat", "down jacket"],
    keyword: /(?:大衣|羽绒服|羽绒|棉服|风衣|派克服|coats?|trench|down[\s-]?jackets?|parkas?)/,
  },
  {
    id: "women-apparel.suits",
    label: "西装套装",
    labelEn: "Suits & Sets",
    sourceAliases: ["西装", "西服", "套装", "两件套", "blazer", "suit"],
    keyword: /(?:西装|西服|套装|两件套|三件套|blazers?|suits?|two[\s-]?piece)/,
  },
  {
    id: "women-apparel.pants",
    label: "长裤",
    labelEn: "Pants",
    sourceAliases: [
      "长裤",
      "休闲裤",
      "阔腿裤",
      "西裤",
      "运动裤",
      "打底裤",
      "pants",
      "trousers",
    ],
    keyword:
      /(?:长裤|休闲裤|阔腿裤|西裤|运动裤|打底裤|工装裤|喇叭裤|紧身裤|pants?|trousers|leggings?|joggers?)/,
  },
  {
    id: "women-apparel.jeans",
    label: "牛仔裤",
    labelEn: "Jeans",
    sourceAliases: ["牛仔裤", "牛仔长裤", "jeans", "denim"],
    keyword: /(?:牛仔裤|牛仔长裤|jeans?|denim)/,
  },
  {
    id: "women-apparel.shorts",
    label: "短裤",
    labelEn: "Shorts",
    sourceAliases: ["短裤", "三分裤", "五分裤", "shorts"],
    keyword: /(?:短裤|三分裤|五分裤|shorts?)/,
  },
  {
    id: "women-apparel.skirts",
    label: "半身裙",
    labelEn: "Skirts",
    sourceAliases: ["半身裙", "短裙", "A字裙", "包臀裙", "skirt"],
    keyword: /(?:半身裙|短裙|a字裙|包臀裙|百褶裙|skirts?)/,
  },
  {
    id: "women-apparel.jumpsuits",
    label: "连体裤",
    labelEn: "Jumpsuits & Rompers",
    sourceAliases: ["连体裤", "连体衣", "背带裤", "jumpsuit", "romper", "overalls"],
    keyword: /(?:连体裤|连体衣|背带裤|jumpsuits?|rompers?|overalls?)/,
  },
  {
    id: "women-apparel.loungewear",
    label: "家居服",
    labelEn: "Loungewear & Sleepwear",
    sourceAliases: ["家居服", "睡衣", "睡袍", "浴袍", "睡衣套装", "loungewear", "pajamas"],
    keyword: /(?:家居服|睡衣|睡袍|浴袍|loungewear|pajamas?|pyjamas?|sleepwear|nightgowns?)/,
  },
  {
    id: "women-apparel.swimwear",
    label: "泳装",
    labelEn: "Swimwear",
    sourceAliases: ["泳衣", "泳装", "比基尼", "连体泳衣", "swimsuit", "bikini"],
    keyword: /(?:泳衣|泳装|比基尼|swimsuits?|bikinis?|swimwear|beachwear)/,
  },
  {
    id: "women-accessories.brooches",
    label: "女士胸针",
    labelEn: "Women Brooches",
    sourceAliases: [
      "女士胸针",
      "胸针",
      "胸花",
      "领针",
      "西装胸针",
      "丝巾扣",
      "防走光胸针",
      "防走光扣",
      "服饰胸针",
      "brooch",
      "brooches",
      "women brooches",
      "enamel pin",
      "enamel pins",
      "lapel pin",
      "collar pin",
      "scarf pin",
      "badge pin",
      "breastpin",
      "corsage",
    ],
    keyword: /(?:女士胸针|胸针|胸花|领针|防走光胸针|防走光扣|丝巾扣|brooch(?:es)?|lapel[\s-]?pins?|enamel[\s-]?pins?|collar[\s-]?pins?|scarf[\s-]?pins?|badge[\s-]?pins?|breastpins?|corsages?)/,
  },
];

const familySignals: Record<string, RegExp> = {
  "women-shoes": /(?:女鞋|女士鞋|女款鞋|女靴|鞋|靴|shoes?|heels?|boots?|sandals?|footwear)/,
  "women-apparel":
    /(?:女装|女士服装|women'?s?[\s-]?(?:clothing|apparel)|ladies[\s-]?(?:clothing|wear)|裙|衬衫|衬衣|卫衣|毛衣|针织|西服|西装|外套|夹克|皮衣|大衣|羽绒|棉服|风衣|裤|t恤|体恤|上衣|背心|吊带|睡衣|家居服|浴袍|泳衣|泳装|比基尼|连体衣|dress|skirt|blouse|shirt|hoodie|sweater|sweatshirt|jacket|coat|pants|trousers|jeans|shorts|jumpsuit|romper|pajama|swimsuit|bikini)/,
  "women-accessories":
    /(?:服饰装饰品|女士配饰|女配饰|女士胸针|胸针|胸花|领针|防走光胸针|防走光扣|丝巾扣|brooch(?:es)?|lapel[\s-]?pins?|enamel[\s-]?pins?|collar[\s-]?pins?|scarf[\s-]?pins?|badge[\s-]?pins?|breastpins?|corsages?|women'?s?[\s-]?accessories)/,
};

const womenShoesKeyword =
  /(?:女鞋|女士鞋|女款鞋|女靴|women'?s?[\s-]?(?:shoes?|footwear)|womens[\s-]?(?:shoes?))/;
const womenApparelKeyword =
  /(?:女装|女士服装|女款|women'?s?[\s-]?(?:clothing|apparel)|womens[\s-]?(?:clothing|wear)|ladies[\s-]?(?:wear|clothing))/;
const womenAccessoriesKeyword =
  /(?:服饰装饰品|女士配饰|女配饰|women'?s?[\s-]?accessories|apparel[\s-]?accessories)/;
const explicitBroochKeyword =
  /(?:女士胸针|胸针|胸花|领针|防走光胸针|防走光扣|丝巾扣|brooch(?:es)?|lapel[\s-]?pins?|enamel[\s-]?pins?|collar[\s-]?pins?|scarf[\s-]?pins?|badge[\s-]?pins?|breastpins?|corsages?)/;
const excludedDemographicContext =
  /(?:童装|童鞋|儿童|婴童|男装|男鞋|男士|男款|情侣|亲子|宠物)/;
const excludedAccessoryContext =
  /(?:鞋垫|鞋架|鞋柜|鞋带|鞋盒|鞋套|鞋刷|袜子|帽子|围巾|手套|箱包|背包|抱枕|床品)/;
const giftOrPairingMention =
  /(?:赠送|附赠|送|赠|搭配|配|含|带)(?:鞋垫|鞋架|鞋柜|鞋带|鞋盒|鞋套|鞋刷|袜子|帽子|围巾|手套|箱包|背包|胸针|胸花|别针)/g;

export interface StandardCategoryEvidence {
  title?: string;
  categoryName?: string;
  categoryPath?: string[];
  attributes?: Array<{ name: string; value: string }>;
}

interface ScoredCategory {
  id: StandardCategoryId;
  score: number;
  matchLength: number;
}

export function inferStandardCategory(
  evidence: StandardCategoryEvidence,
): StandardCategoryId | undefined {
  const title = normalize(evidence.title ?? "");
  const categoryName = normalize(evidence.categoryName ?? "");
  const path = (evidence.categoryPath ?? []).map(normalize).filter(Boolean);
  const lastSegment = path.at(-1) ?? "";
  const pathText = path.join(" ");
  const searchText = `${title} ${categoryName} ${pathText}`;
  const attributeText = normalize(
    (evidence.attributes ?? [])
      .map((attribute) => `${attribute.name} ${attribute.value}`)
      .join(" "),
  );
  const categoryContext = `${categoryName} ${pathText}`;
  const titleWithoutGiftMentions = title.replace(giftOrPairingMention, "");
  const isExplicitBroochProduct =
    explicitBroochKeyword.test(titleWithoutGiftMentions)
    || explicitBroochKeyword.test(categoryContext);
  if (
    excludedDemographicContext.test(searchText)
    || excludedAccessoryContext.test(categoryContext)
    || excludedAccessoryContext.test(titleWithoutGiftMentions)
  ) {
    return undefined;
  }

  const scored: ScoredCategory[] = standardCategories.flatMap((definition) => {
    const family = definition.id.split(".")[0]!;
    // 胸针标题常含“大衣/毛衣/西装/开衫”等穿搭场景词，明确为胸针时禁止女装子类抢占。
    if (isExplicitBroochProduct && family === "women-apparel") return [];
    const signal = familySignals[family];
    if (signal && !signal.test(searchText)) return [];
    if (definition.excludedKeyword?.test(`${searchText} ${attributeText}`)) {
      return [];
    }
    let score = 0;
    let matchLength = 0;
    const aliases = definition.sourceAliases.map(normalize).filter(Boolean);
    const matchAlias = (haystack: string): string | undefined =>
      aliases
        .filter((alias) => haystack.includes(alias))
        .sort((left, right) => right.length - left.length)[0];
    const lastAlias = lastSegment ? matchAlias(lastSegment) : undefined;
    if (lastAlias) {
      score = Math.max(score, 4);
      matchLength = Math.max(matchLength, lastAlias.length);
    }
    const nameAlias = categoryName ? matchAlias(categoryName) : undefined;
    if (nameAlias) {
      score = Math.max(score, 3);
      matchLength = Math.max(matchLength, nameAlias.length);
    }
    if (!title && !categoryName && !pathText) return [];
    const keywordMatch =
      definition.keyword.exec(titleWithoutGiftMentions)?.[0]
      ?? definition.keyword.exec(categoryName)?.[0];
    if (keywordMatch) {
      score = Math.max(score, 2);
      matchLength = Math.max(matchLength, keywordMatch.length);
    }
    const pathAlias = pathText ? matchAlias(pathText) : undefined;
    if (pathAlias) {
      score = Math.max(score, 1);
      matchLength = Math.max(matchLength, pathAlias.length);
    }
    const attrAlias = attributeText ? matchAlias(attributeText) : undefined;
    if (score > 0 && attrAlias) {
      score += 1;
      matchLength = Math.max(matchLength, attrAlias.length);
    }
    return score ? [{ id: definition.id, score, matchLength }] : [];
  });

  const best = highestScore(scored);
  if (!best) {
    if (isExplicitBroochProduct) {
      return "women-accessories.brooches";
    }
    if (womenAccessoriesKeyword.test(categoryContext)) {
      return "women-accessories";
    }
    if (womenShoesKeyword.test(searchText) || familySignals["women-shoes"]!.test(searchText)) {
      return "women-shoes";
    }
    return womenApparelKeyword.test(searchText) || familySignals["women-apparel"]!.test(searchText)
      ? "women-apparel"
      : undefined;
  }
  return best;
}

function highestScore(scored: ScoredCategory[]): StandardCategoryId | undefined {
  if (!scored.length) return undefined;
  const top = Math.max(...scored.map((item) => item.score));
  const winners = scored.filter((item) => item.score === top);
  if (winners.length === 1) return winners[0]!.id;
  const longest = Math.max(...winners.map((item) => item.matchLength));
  const specific = winners.filter((item) => item.matchLength === longest);
  return specific.length === 1 ? specific[0]!.id : undefined;
}

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
}
