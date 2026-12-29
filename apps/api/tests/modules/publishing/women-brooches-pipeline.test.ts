import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { libraryPad } from "../../../src/modules/publishing/pad-library.js";
import {
  packageFieldDefault,
  resolvePackage,
} from "../../../src/modules/publishing/package-field-defaults.js";
import {
  detectEvidenceScope,
  publicationScopeForName,
  resolvePlatformCategory,
} from "../../../src/modules/publishing/platform-category-resolver.js";
import { inferStandardCategory } from "../../../src/modules/collection/standard-categories.js";
import {
  detectCopyCategoryScope,
  draftCopyPrompt,
  inspectDraftCopyNaturalness,
} from "../../../src/modules/publishing/draft-copy-ai.js";
import { styleExtractionPrompt } from "../../../src/modules/publishing/draft-copy-vision.js";
import {
  detectWomenBroochesSubcategory,
} from "../../../src/modules/publishing/shein-women-brooches-seo.js";
import { imageGenPrompt } from "../../../src/modules/publishing/image-gen-ai.js";
import {
  checkCompetitorCategoryScope,
  estimateProductWeight,
} from "../../../src/modules/selection/auto-selection-rules.js";
import {
  BUILTIN_STRATEGY_PACKS,
  SHEIN_US_WOMEN_BROOCHES_PACK,
} from "../../../src/modules/selection/radar/strategy-packs.js";
import { evaluateWithForwarder } from "../../../src/modules/selection/product-selection.js";
import { seedForwarderQuote } from "../../../src/modules/selection/forwarders.js";

describe("women brooches full-pipeline matching (服饰装饰品 > 女士配饰 > 女士胸针)", () => {
  test("strategy pack is registered with brooch weight rules and category scope guardrails", () => {
    expect(BUILTIN_STRATEGY_PACKS.some((p) => p.id === "shein-us-women-brooches")).toBe(true);
    expect(SHEIN_US_WOMEN_BROOCHES_PACK.categoryCode).toBe("women_brooches");
    expect(SHEIN_US_WOMEN_BROOCHES_PACK.defaultWeightKg).toBe(0.03);

    expect(estimateProductWeight("3pcs pearl brooch set", SHEIN_US_WOMEN_BROOCHES_PACK).weightKg).toBe(0.06);
    expect(estimateProductWeight("rhinestone crystal brooch", SHEIN_US_WOMEN_BROOCHES_PACK).weightKg).toBe(0.04);
    expect(estimateProductWeight("enamel flower lapel pin", SHEIN_US_WOMEN_BROOCHES_PACK).weightKg).toBe(0.025);

    expect(
      checkCompetitorCategoryScope(
        { title: "Women Pearl Flower Brooch Pin for Coat" },
        SHEIN_US_WOMEN_BROOCHES_PACK.categoryScope,
      ).passed,
    ).toBe(true);
    expect(
      checkCompetitorCategoryScope(
        { title: "Women Gold Hoop Earrings" },
        SHEIN_US_WOMEN_BROOCHES_PACK.categoryScope,
      ).passed,
    ).toBe(false);
    expect(
      checkCompetitorCategoryScope(
        { title: "Cute Bag Charm Keychain" },
        SHEIN_US_WOMEN_BROOCHES_PACK.categoryScope,
      ).passed,
    ).toBe(false);
  });

  test("selection evaluation accepts lightweight brooches (0.025 kg) and applies brooch purchase limit", () => {
    const result = evaluateWithForwarder(
      {
        category: "women_brooches",
        productCode: "BROOCH-001",
        supplierProductUrl: "https://detail.1688.com/offer/112233445566.html",
        supplierPriceCny: 8,
        shippingCostCny: 3,
        weightKg: 0.025,
        competitorProductUrl: "https://us.shein.com/Women-Pearl-Brooch-p-99887766.html",
        competitorPriceUsd: 12.99,
      },
      {
        forwarderId: "forwarder-default",
        name: "默认货代",
        ...seedForwarderQuote,
        enabled: true,
        isPrimary: true,
        createdAt: "",
        updatedAt: "",
      },
    );
    expect(result.calculations.purchaseLimitCny).toBe(35);
    expect(result.recommendation.failedChecks).not.toContain("weight");
    expect(result.recommendation.failedChecks).not.toContain("purchase_price");
  });

  test("publishing resolver matches 服饰装饰品 > 女士配饰 > 女士胸针 even with apparel words in title", () => {
    const catalog = {
      truncated: false,
      categories: [
        {
          id: "cat-coat",
          label: "女士大衣",
          leaf: true,
          path: [{ id: "1", label: "女士服装" }, { id: "2", label: "外套" }, { id: "cat-coat", label: "女士大衣" }],
        },
        {
          id: "cat-earring",
          label: "女士耳环",
          leaf: true,
          path: [{ id: "10", label: "服饰装饰品" }, { id: "11", label: "女士配饰" }, { id: "cat-earring", label: "女士耳环" }],
        },
        {
          id: "cat-brooch",
          label: "女士胸针",
          leaf: true,
          path: [{ id: "10", label: "服饰装饰品" }, { id: "11", label: "女士配饰" }, { id: "cat-brooch", label: "女士胸针" }],
        },
      ],
    };

    expect(publicationScopeForName("女士胸针")).toBe("women-accessories");
    expect(publicationScopeForName("服饰装饰品")).toBe("women-accessories");
    expect(
      detectEvidenceScope({
        title: "Women's Vinyl Record Music Enamel Brooch Pin",
        sourceCategoryName: "女士胸针",
        sourceCategoryPath: ["服饰装饰品", "女士配饰", "女士胸针"],
      }),
    ).toBe("women-accessories");

    const resolved = resolvePlatformCategory(catalog, {
      title: "高档珍珠胸针女西装大衣配饰",
      standardCategoryId: "women-accessories.brooches",
      sourceCategoryPath: ["服饰装饰品", "女士配饰", "女士胸针"],
    });
    expect(resolved.confidence).toBe("high");
    expect(resolved.selectedCategoryId).toBe("cat-brooch");
  });

  test("copy AI and image gen AI detect women_brooches before apparel", () => {
    const evidence = {
      platform: "shein-us-marketplace",
      sourceTitle: "复古珍珠胸针女西装大衣毛衣开衫别针",
      sourceCategoryPath: ["服饰装饰品", "女士配饰", "女士胸针"],
      standardCategoryId: "women-accessories.brooches",
      sourceParameters: [],
      variantValues: ["Gold"],
    };
    expect(detectCopyCategoryScope(evidence)).toBe("women_brooches");
    const prompt = draftCopyPrompt(evidence);
    expect(prompt).toContain("Brooch Pin / Lapel Pin");
    expect(prompt).toContain("Vintage Faux Pearl & Rhinestone Brooch Pin");

    const imgPrompt = imageGenPrompt({
      sourceImagePath: "/tmp/brooch.png",
      template: "studio_cleanup",
      categoryScope: "women_brooches",
    });
    expect(imgPrompt).toContain("women's fashion brooch pin");
  });

  test("package defaults for brooches are 10g and 10x10x5cm while non-brooches keep 500g and 25x15x10cm", () => {
    const broochProduct = {
      sourceProductId: "p-brooch",
      archived: false,
      source: { platform: "1688", productId: "1", canonicalUrl: "https://detail.1688.com/offer/1.html" },
      title: { language: "zh-CN", text: "珍珠山茶花胸针女大衣配饰" },
      standardCategoryId: "women-accessories.brooches",
      variants: { axes: [], skus: [] },
      resources: [],
      collectedAt: "2026-12-27T00:00:00.000Z",
    };
    const pkg = resolvePackage(broochProduct);
    expect(pkg.weightGrams).toBe(10);
    expect(pkg.dimensionsCm).toEqual({ length: 10, width: 10, height: 5 });
    expect(pkg.volumeCubicCm).toBe(500);
    expect(pkg.weightSource).toBe("generated");
    expect(pkg.dimensionsSource).toBe("generated");
    expect(packageFieldDefault(broochProduct, { id: "packageWeight", label: "包装重量(g)" })?.value).toBe(10);
    expect(packageFieldDefault(broochProduct, { id: "packageLength", label: "包装长度" })?.value).toBe(10);
    expect(packageFieldDefault(broochProduct, { id: "packageWidth", label: "包装宽度" })?.value).toBe(10);
    expect(packageFieldDefault(broochProduct, { id: "packageHeight", label: "包装高度" })?.value).toBe(5);

    const coatProduct = {
      ...broochProduct,
      sourceProductId: "p-coat",
      title: { language: "zh-CN", text: "法式毛呢大衣女冬季送胸针" },
      standardCategoryId: "women-apparel.coats",
    };
    const coatPkg = resolvePackage(coatProduct);
    expect(coatPkg.weightGrams).toBe(500);
    expect(coatPkg.dimensionsCm).toEqual({ length: 25, width: 15, height: 10 });
  });

  test("brooch SEO rules detect subcategories, isolate prompt from shoe rules, and block non-compliant claims", () => {
    const baseEvidence = {
      platform: "shein-us-marketplace",
      sourceTitle: "高档珍珠水钻胸针",
      sourceCategoryPath: ["服饰装饰品", "女士配饰", "女士胸针"],
      standardCategoryId: "women-accessories.brooches",
      sourceParameters: [],
      variantValues: ["Gold"],
    };

    expect(detectWomenBroochesSubcategory(baseEvidence)).toBe("pearl_rhinestone");
    expect(detectWomenBroochesSubcategory({ ...baseEvidence, sourceTitle: "山茶花蝴蝶结胸花" })).toBe("floral_bow");
    expect(detectWomenBroochesSubcategory({ ...baseEvidence, sourceTitle: "滴油珐琅蝴蝶胸针" })).toBe("enamel_novelty");
    expect(detectWomenBroochesSubcategory({ ...baseEvidence, sourceTitle: "珍珠丝巾扣防走光领针" })).toBe("scarf_collar_pin");
    expect(detectWomenBroochesSubcategory({ ...baseEvidence, sourceTitle: "4件装珍珠胸针套装" })).toBe("brooch_set");

    const prompt = draftCopyPrompt(baseEvidence);
    expect(prompt).toContain("【女士胸针事实核对】");
    expect(prompt).toContain("【SHEIN US 女士胸针选词参考");
    expect(prompt).not.toContain("按整鞋判断");
    expect(prompt).not.toContain("鞋头/跟型/闭合");

    const cleanIssues = inspectDraftCopyNaturalness(
      {
        title: "Women's Vintage Faux Pearl & Rhinestone Brooch Pin, Gold-Tone Lapel Pin for Coats & Blazers",
        description: "Elevate outerwear and blazers with this faux pearl and rhinestone brooch pin.\n• Glossy faux pearls paired with sparkling rhinestones\n• Smooth gold-tone finish with secure pin-back clasp",
        searchKeywords: ["pearl brooch", "rhinestone lapel pin", "gold tone brooch"],
      },
      baseEvidence,
    );
    expect(cleanIssues).toEqual([]);

    const badIssues = inspectDraftCopyNaturalness(
      {
        title: "Women's High-End Niche Luxury Real Pearl 18K Gold Chanel Brooch Pin, Anti-Exposure Brooch, Vintage Brooch",
        description: "Made with 925 sterling silver and real diamond accents.",
        searchKeywords: ["pearl brooch"],
      },
      baseEvidence,
    );
    expect(badIssues.some((issue) => issue.includes("faux pearl"))).toBe(true);
    expect(badIssues.some((issue) => issue.includes("gold-tone"))).toBe(true);
    expect(badIssues.some((issue) => issue.includes("silver-tone"))).toBe(true);
    expect(badIssues.some((issue) => issue.includes("rhinestone"))).toBe(true);
    expect(badIssues.some((issue) => issue.includes("anti-exposure"))).toBe(true);
    expect(badIssues.some((issue) => issue.includes("niche luxury"))).toBe(true);
    expect(badIssues.some((issue) => issue.includes("chanel"))).toBe(true);
    expect(badIssues.some((issue) => issue.includes("重复 3 次及以上"))).toBe(true);

    const broochVisionPrompt = styleExtractionPrompt({
      sourceProductId: "p-brooch",
      archived: false,
      source: { platform: "1688", productId: "1", canonicalUrl: "https://detail.1688.com/offer/1.html" },
      title: { language: "zh-CN", text: "高档珍珠山茶花胸针" },
      standardCategoryId: "women-accessories.brooches",
      variants: { axes: [], skus: [] },
      resources: [],
    });
    expect(broochVisionPrompt).toContain("胸针资深视觉买手");
    expect(broochVisionPrompt).toContain("faux pearl");

    const shoeVisionPrompt = styleExtractionPrompt({
      sourceProductId: "p-shoe",
      archived: false,
      source: { platform: "1688", productId: "2", canonicalUrl: "https://detail.1688.com/offer/2.html" },
      title: { language: "zh-CN", text: "毛绒厚底拖鞋" },
      standardCategoryId: "women-shoes.slippers",
      variants: { axes: [], skus: [] },
      resources: [],
    });
    expect(shoeVisionPrompt).toContain("女鞋/女装资深视觉买手");
  });

  test("regression: English enamel pin title is detected as brooch and never triggers shoe naturalness checks", () => {
    const enamelTitle = "Music Heals My Soul Vinyl Record Turntable Enamel Pin Retro";
    expect(inferStandardCategory({ title: enamelTitle })).toBe("women-accessories.brooches");

    const enamelEvidence = {
      platform: "shein-us-marketplace",
      sourceTitle: enamelTitle,
      standardCategoryId: null,
      sourceParameters: [],
      variantValues: [],
    };
    expect(detectCopyCategoryScope(enamelEvidence)).toBe("women_brooches");
    expect(
      inspectDraftCopyNaturalness(
        {
          title: "Women's Retro Vinyl Record Turntable Enamel Pin, Gold-Tone Music Lapel Pin for Jackets & Totes",
          description: "Add a retro music touch to denim jackets and canvas totes with this enamel lapel pin.\n• Crisp vinyl turntable enamel detailing\n• Smooth gold-tone alloy outline with secure pin-back clasp",
          searchKeywords: ["enamel pin", "music lapel pin", "vinyl record brooch"],
        },
        enamelEvidence,
      ),
    ).toEqual([]);

    // General scope must never fall through to women's shoes checks
    const generalIssues = inspectDraftCopyNaturalness(
      {
        title: "Vintage Ceramic Coffee Mug, Minimalist Matte Tableware for Home Kitchen & Office",
        description: "A clean ceramic coffee mug for daily morning routines.",
        searchKeywords: ["ceramic mug", "coffee cup"],
      },
      {
        platform: "shein-us-marketplace",
        sourceTitle: "Vintage Ceramic Coffee Mug",
        standardCategoryId: null,
        sourceParameters: [],
        variantValues: [],
      },
    );
    expect(generalIssues).toEqual([]);
  });

  test("libraryPad falls back to draft main image when pad library category is empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "eca-pad-fallback-"));
    try {
      const mainImgPath = join(dir, "main.png");
      // Minimal valid 1x1 PNG
      const pngBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      );
      writeFileSync(mainImgPath, pngBytes);
      const baseDefaults = {
        shipFrom: "CN",
        warehouse: "JFK",
        currency: "USD",
        logisticsTemplate: "",
        serviceTemplate: "",
      };
      const result = libraryPad(dir, {
        draftId: "draft-pad-fallback-1",
        platform: "shein-us-marketplace",
        content: {
          categoryId: "7698",
          title: { value: "Women's Vintage Enamel Pin", source: "manual" },
          sourceTitle: "Music Heals My Soul Vinyl Record Turntable Enamel Pin Retro",
          description: { value: "", source: "manual" },
          media: [
            {
              assetRef: mainImgPath,
              sourceAssetRef: "skc/main.png",
              sourceResourceId: "image-1",
              sourceRole: "main",
              colorValueId: "3216-1",
              width: 1,
              height: 1,
            },
          ],
          skus: [],
          variantAxes: [],
          dynamicFields: {},
          defaults: baseDefaults,
        },
      });
      expect(result.error).toBeUndefined();
      expect(result.pad?.name).toBe("商品主图（自动回退）");
      expect(result.pad?.assetRef).toBe(mainImgPath);

      const emptyResult = libraryPad(dir, {
        draftId: "draft-pad-fallback-empty",
        platform: "shein-us-marketplace",
        content: {
          categoryId: "7698",
          title: { value: "No Media Product", source: "manual" },
          sourceTitle: "No Media Product",
          description: { value: "", source: "manual" },
          media: [],
          skus: [],
          variantAxes: [],
          dynamicFields: {},
          defaults: baseDefaults,
        },
      });
      expect(emptyResult.pad).toBeUndefined();
      expect(emptyResult.error).toContain("没有可用图片");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
