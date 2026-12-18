import { describe, expect, test } from "vitest";
import type { DraftCopyEvidence } from "../src/draft-copy-ai.js";
import {
  detectWomenShoesSubcategory,
  extractConfirmedHotColors,
  getWomenShoesSeoProfile,
  inspectWomenShoesSeoIssues,
} from "../src/shein-women-shoes-seo.js";

function baseEvidence(overrides: Partial<DraftCopyEvidence> = {}): DraftCopyEvidence {
  return {
    platform: "shein-us-marketplace",
    sourceTitle: "",
    sourceParameters: [],
    variantValues: [],
    ...overrides,
  };
}

describe("SHEIN US women's shoes SEO profiles and checks", () => {
  test("routes all 6 women's shoes subcategories accurately, preferring visual brief over noisy source titles", () => {
    expect(detectWomenShoesSubcategory(baseEvidence({
      sourceTitle: "毛毛拖鞋女夏季沙滩凉鞋",
      visualBrief: { productPositioning: "fluffy faux fur platform wedge slides" },
    }))).toBe("fluffy_slippers");

    expect(detectWomenShoesSubcategory(baseEvidence({
      sourceCategoryPath: ["女鞋", "凉鞋", "平底凉鞋"],
      sourceTitle: "女士编织方头沙滩一字凉拖",
    }))).toBe("sandals_slides");

    expect(detectWomenShoesSubcategory(baseEvidence({
      standardCategoryId: "women-shoes.loafers",
      sourceTitle: "英伦风厚底乐福鞋女单鞋",
    }))).toBe("flats_loafers");

    expect(detectWomenShoesSubcategory(baseEvidence({
      sourceCategoryPath: ["女鞋", "浅口高跟鞋"],
      sourceTitle: "酒红色水钻蝴蝶结猫跟后空高跟鞋",
    }))).toBe("heels_pumps");

    expect(detectWomenShoesSubcategory(baseEvidence({
      sourceCategoryPath: ["女鞋", "靴子", "及膝靴"],
      sourceTitle: "黑色搭扣骑士靴高筒靴",
    }))).toBe("boots");

    expect(detectWomenShoesSubcategory(baseEvidence({
      sourceCategoryPath: ["女鞋", "运动鞋"],
      sourceTitle: "厚底网面透气老爹鞋女",
    }))).toBe("sneakers_clogs");
  });

  test("extracts confirmed official hot colors from variants and color parameters", () => {
    expect(extractConfirmedHotColors(baseEvidence({
      variantValues: ["酒红色", "黑色", "37", "38"],
    }))).toEqual(["Black", "Burgundy"]);

    expect(extractConfirmedHotColors(baseEvidence({
      sourceParameters: [{ name: "颜色", value: "香槟金" }],
    }))).toEqual(["Gold"]);
  });

  test("uses a confirmed visual style and primary color ahead of conflicting supplier metadata", () => {
    const evidence = baseEvidence({
      standardCategoryId: "women-shoes.loafers",
      sourceCategoryPath: ["女鞋", "乐福鞋"],
      sourceTitle: "白色方头乐福鞋",
      sourceParameters: [{ name: "颜色", value: "白色" }],
      variantValues: ["white", "38"],
      visualBrief: {
        productPositioning: "almond toe Chelsea boots",
        silhouetteAndDetails: ["Primary color: Black", "gold buckle"],
      },
    });
    expect(detectWomenShoesSubcategory(evidence)).toBe("boots");
    expect(extractConfirmedHotColors(evidence)).toEqual(["Black"]);
  });

  test.each([
    ["molded rubber slides", "Warm and cozy for winter.", "EVA/PVC/Rubber"],
    ["open-toe strappy sandals", "Pair with winter outfits.", "露趾或细带凉鞋"],
  ])("flags season conflicts in descriptions for %s", (productPositioning, description, reason) => {
    const issues = inspectWomenShoesSeoIssues({
      title: "Women's Slip-On Slides",
      description,
      searchKeywords: ["women slip on"],
    }, baseEvidence({ visualBrief: { productPositioning } }));
    expect(issues.join("\n")).toContain(reason);
  });

  test("allows winter language on fleece boots with a rubber outsole", () => {
    expect(inspectWomenShoesSeoIssues({
      title: "Women's Fleece-Lined Boots with Textured Rubber Outsoles",
      description: "Warm fleece lining for winter.",
      searchKeywords: ["winter boots"],
    }, baseEvidence({
      sourceParameters: [{ name: "外底材质", value: "橡胶" }],
      visualBrief: { productPositioning: "fleece-lined boots with rubber outsole" },
    }))).toEqual([]);
  });

  test("rejects unsupported performance and appended keyword lists", () => {
    const issues = inspectWomenShoesSeoIssues({
      title: "Women's Waterproof Slide Sandals",
      description: "Textured Non-Slip outsole.\nKeywords: lightweight sandals",
      searchKeywords: ["slide sandals"],
    }, baseEvidence({ sourceParameters: [{ name: "防水", value: "否" }] }));
    expect(issues.join("\n")).toContain("删除 Waterproof");
    expect(issues.join("\n")).toContain("删除 Non-Slip");
    expect(issues.join("\n")).toContain("独立关键词列表");
  });

  test("exposes collected official Popular and Fast-Growing search terms per subcategory", () => {
    expect(getWomenShoesSeoProfile("boots").popularSearchTerms).toContain("fur boots");
    expect(getWomenShoesSeoProfile("boots").fastGrowingTerms).toContain("cowgirl boots women");
    expect(getWomenShoesSeoProfile("heels_pumps").popularSearchTerms).toContain("burgundy heels");
    expect(getWomenShoesSeoProfile("heels_pumps").popularSearchTerms).toContain("kitten heels");
    expect(getWomenShoesSeoProfile("sneakers_clogs").popularSearchTerms).toContain("clogs for women");
  });

  test("flags trademark/promo leaks, material-occasion conflicts, and unverified claims", () => {
    const stilettoIssues = inspectWomenShoesSeoIssues(
      {
        title: "Women's Red Bottom Heels Stiletto for Walking Beach",
        description: "Crocs inspired party heels.",
        searchKeywords: ["red bottom heels", "cuccoo shoes"],
      },
      baseEvidence({
        sourceParameters: [{ name: "鞋面材质", value: "PU" }],
      }),
    );

    expect(stilettoIssues.some((i) => i.includes("Crocs"))).toBe(true);
    expect(stilettoIssues.some((i) => i.includes("CUCCOO"))).toBe(true);
    expect(stilettoIssues.some((i) => i.includes("red bottom heels"))).toBe(true);
    expect(stilettoIssues.some((i) => i.includes("细高跟"))).toBe(true);

    const snowBootIssues = inspectWomenShoesSeoIssues(
      {
        title: "Women's Warm Fleece-Lined Snow Boots for Summer Breathable Mesh",
        description: "Warm winter boots.",
        searchKeywords: ["summer snow boots"],
      },
      baseEvidence(),
    );
    expect(snowBootIssues.some((i) => i.includes("雪地靴"))).toBe(true);
  });

  test("allows Wide Calf and Genuine Leather when confirmed by evidence", () => {
    const issues = inspectWomenShoesSeoIssues(
      {
        title: "Women's Black Wide Calf Genuine Leather Knee-High Riding Boots, Low Block Heel Tall Boots",
        description: "Genuine leather shaft with wide calf fit.",
        searchKeywords: ["wide calf black boots", "knee high riding boots"],
      },
      baseEvidence({
        sourceParameters: [
          { name: "鞋面材质", value: "头层牛皮" },
          { name: "筒围", value: "加宽筒" },
        ],
      }),
    );
    expect(issues).toEqual([]);
  });

  test.each([
    {
      name: "mid-calf slouchy boots",
      subcategory: "boots",
      evidence: baseEvidence({
        standardCategoryId: "women-shoes.mid-calf-boots",
        sourceCategoryPath: ["女鞋", "靴子", "中筒靴"],
        sourceTitle: "黑色绒面堆堆靴中筒平底后系带长靴",
        variantValues: ["black", "37", "38", "39"],
        visualTags: ["black", "faux suede", "slouchy", "round toe", "flat heel", "back lace-up"],
      }),
      badTitle: "Women's Stylish Mid-Calf Boots, Round Toe Low Heel Lace-Up, Sueded Texture Daily Wear",
      expectedIssues: ["空洞形容词", "非搜索习惯的生硬表述", "标题第二段缺少贴合实物的同义鞋类大词"],
      goodTitle: "Women's Black Faux Suede Slouchy Mid-Calf Boots, Round-Toe Back Lace-Up Flat Heel Pull-On Tall Boots, Fall & Winter Daily Wear",
    },
    {
      name: "fluffy platform slides",
      subcategory: "fluffy_slippers",
      evidence: baseEvidence({
        standardCategoryId: "women-shoes.slippers",
        sourceCategoryPath: ["女鞋", "拖鞋", "居家拖鞋"],
        sourceTitle: "毛毛拖鞋厚底坡跟居家防滑夏季沙滩鞋",
        sourceParameters: [{ name: "鞋面材质", value: "毛绒" }],
        variantValues: ["black", "36", "37", "38", "39"],
        visualBrief: { productPositioning: "fluffy faux fur platform wedge slides" },
      }),
      badTitle: "Women's Cute Fluffy Platform Slippers, Open Toe Wedge, Summer Beach Wear",
      expectedIssues: ["空洞形容词", "标题第二段缺少贴合实物的同义鞋类大词"],
      goodTitle: "Women's Black Fluffy Faux Fur Platform Wedge Slides, Open-Toe Slip-On Fuzzy House Slippers, Fall & Winter Indoor Outdoor",
    },
    {
      name: "patent mary jane flats",
      subcategory: "flats_loafers",
      evidence: baseEvidence({
        standardCategoryId: "women-shoes.flats",
        sourceCategoryPath: ["女鞋", "平底单鞋"],
        sourceTitle: "法式漆皮方头蝴蝶结玛丽珍平底单鞋",
        sourceParameters: [{ name: "鞋面材质", value: "漆皮PU" }],
        variantValues: ["black", "36", "37", "38"],
        visualBrief: { productPositioning: "black patent square-toe Mary Janes" },
      }),
      badTitle: "Women's Fashionable Bow Mary Janes, Glossy Surface Square Toe, Everyday Styling",
      expectedIssues: ["空洞形容词", "非搜索习惯的生硬表述", "标题第二段缺少贴合实物的同义鞋类大词", "泛化场景词"],
      goodTitle: "Women's Black Patent Bow Mary Janes, Square-Toe Buckle Strap Ballet Flats, Office & Daily Wear",
    },
    {
      name: "burgundy slingback kitten heels",
      subcategory: "heels_pumps",
      evidence: baseEvidence({
        standardCategoryId: "women-shoes.pumps",
        sourceCategoryPath: ["女鞋", "浅口高跟鞋"],
        sourceTitle: "酒红色水钻尖头细猫跟后空包头高跟鞋",
        sourceParameters: [{ name: "颜色", value: "酒红色" }],
        variantValues: ["burgundy", "36", "37", "38"],
        visualBrief: { productPositioning: "burgundy pointed-toe slingback pumps" },
      }),
      badTitle: "Women's Trendy Burgundy Slingback Pumps, Pointed Toe Low Heel, Party Outfits",
      expectedIssues: ["空洞形容词", "标题第二段缺少贴合实物的同义鞋类大词"],
      goodTitle: "Women's Burgundy Rhinestone Bow Slingback Pumps, Pointed-Toe Low Kitten Heels, Dressy Party & Office Wear",
    },
  ])("enforces universal lead-in, jargon, and 2nd-segment noun rules for $name", ({
    subcategory,
    evidence,
    badTitle,
    expectedIssues,
    goodTitle,
  }) => {
    expect(detectWomenShoesSubcategory(evidence)).toBe(subcategory);
    const badIssues = inspectWomenShoesSeoIssues(
      { title: badTitle, description: "Clean verified description.", searchKeywords: ["women shoes"] },
      evidence,
    );
    for (const marker of expectedIssues) {
      expect(badIssues.join("\n")).toContain(marker);
    }
    const goodIssues = inspectWomenShoesSeoIssues(
      { title: goodTitle, description: "Clean verified description.", searchKeywords: ["women shoes"] },
      evidence,
    );
    expect(goodIssues).toEqual([]);
  });
});
