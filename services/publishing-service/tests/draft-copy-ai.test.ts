import { describe, expect, test, vi } from "vitest";
import {
  cleanSourceTitleSeasonalNoise,
  createDraftCopyAi,
  draftCopyPrompt,
  draftCopyTitleLength,
  initialDraftCopyTemperature,
  maxDraftCopyTitleLength,
  type DraftCopyEvidence,
} from "../src/draft-copy-ai.js";
import { readDraftCopyAiConfig } from "../src/draft-copy-ai-config.js";
import { getWomenShoesSeoProfile, inspectWomenShoesSeoIssues } from "../src/shein-women-shoes-seo.js";

const evidence: DraftCopyEvidence = {
  platform: "shein-us-marketplace",
  sourceTitle: "Women loafers casual shoes",
  sourceCategoryPath: ["女鞋", "乐福鞋"],
  standardCategoryId: "women-shoes.loafers",
  sourceParameters: [{ name: "鞋面材质", value: "PU" }],
  variantValues: ["black", "white"],
};

function config(overrides: Record<string, unknown> = {}) {
  return {
    provider: "commandcode",
    apiKey: "test-key",
    baseUrl: "https://copy.example/v1",
    model: "commandcode/deepseek-v4.1-flash",
    fallbackModels: [],
    timeoutMs: 5_000,
    maxAttempts: 3,
    concurrency: 2,
    ...overrides,
  };
}

function completion(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function content(payload: unknown) {
  return completion({ choices: [{ message: { content: JSON.stringify(payload) } }] });
}

describe("draft copy AI boundary", () => {
  test("calls the configured OpenAI-compatible endpoint with the pinned model and evidence only", async () => {
    const fetchImpl = vi.fn(async () => content({
      title: "Women's Casual Slip-On Loafers, Comfortable Everyday Flats",
      description: "Design Highlights:\nEasy slip-on loafers.\nOccasion & Styling:\nGreat for daily wear.",
      searchKeywords: ["women slip on loafers", "casual comfort flats", "Women Slip On Loafers"],
    }));
    const ai = createDraftCopyAi(config(), fetchImpl)!;

    const result = await ai.generateCopy({
      ...evidence,
      visualTags: ["square toe", "metal buckle"],
    });

    expect(result).toMatchObject({
      title: "Women's Casual Slip-On Loafers, Comfortable Everyday Flats",
      description: "Design Highlights:\nEasy slip-on loafers.\nOccasion & Styling:\nGreat for daily wear.",
      searchKeywords: ["women slip on loafers", "casual comfort flats"],
      provider: "commandcode",
      model: "commandcode/deepseek-v4.1-flash",
      promptVersion: "draft-copy-v10",
    });
    const [url, init] = fetchImpl.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://copy.example/v1/chat/completions");
    expect(init.headers).toMatchObject({ authorization: "Bearer test-key" });
    const body = JSON.parse(String(init.body)) as {
      model: string;
      temperature: number;
      messages: Array<{ content: string }>;
    };
    expect(body.model).toBe("commandcode/deepseek-v4.1-flash");
    expect(body.temperature).toBe(initialDraftCopyTemperature);
    expect(body.temperature).toBeGreaterThanOrEqual(0.25);
    expect(body.temperature).toBeLessThanOrEqual(0.35);
    const prompt = body.messages[0]!.content;
    expect(prompt).toContain("Women loafers casual shoes");
    expect(prompt).toContain("女鞋 > 乐福鞋");
    expect(prompt).toContain("鞋面材质=PU");
    expect(prompt).toContain("square toe, metal buckle");
    expect(prompt).toContain("图片视觉买手简报");
    expect(prompt).toContain("SHEIN US 爆款对照示例");
    expect(prompt).toContain("100-145");
    expect(prompt).toContain(String(maxDraftCopyTitleLength));
    expect(prompt).toContain("不含品牌词");
    // 只发文本证据，不发送凭据、Cookie 或图片。
    expect(prompt).not.toMatch(/cookie|authorization|bearer/i);
  });

  test("adds a supported wearing occasion only to the description and ignores older scene labels", async () => {
    const base = {
      title: "Women's Round-Toe Knee-High Riding Boots with Buckle Straps",
      description: "A full-length zipper runs along the inside.\n• Rounded toe\n• Buckle straps\n• Block heels",
      searchKeywords: ["riding boots"],
    };
    const ai = createDraftCopyAi(config(), vi.fn(async () => content(base)))!;
    const bootsEvidence = { ...evidence, standardCategoryId: "women-shoes.boots", sourceTitle: "女靴" };
    const occasionSuggestion = "Wear these riding boots for a casual weekend outing.";
    expect(await ai.generateCopy({
      ...bootsEvidence,
      visualBrief: { productPositioning: "knee-high riding boots", occasionSuggestion },
    })).toMatchObject({ ...base, description: `${base.description}\n• ${occasionSuggestion}` });
    expect(await ai.generateCopy({
      ...bootsEvidence,
      visualBrief: { productPositioning: "knee-high riding boots", wearingOccasions: ["casual outings"] },
    })).toMatchObject(base);
  });

  test("omits a photo-based occasion that conflicts with the shoe's material and use", async () => {
    const base = {
      title: "Women's Fluffy Platform Slides",
      description: "A plush wide strap tops a wedge sole.",
      searchKeywords: ["fluffy slides"],
    };
    const ai = createDraftCopyAi(config(), vi.fn(async () => content(base)))!;
    expect(await ai.generateCopy({
      ...evidence,
      visualBrief: {
        productPositioning: "fluffy platform slides",
        occasionSuggestion: "Wear these slides for a summer beach outing.",
      },
    })).toMatchObject(base);
  });

  test("accepts exactly the title limit and refuses a longer title instead of truncating it", async () => {
    const longest = "a".repeat(maxDraftCopyTitleLength);
    const accepted = createDraftCopyAi(config(), vi.fn(async () => content({
      title: longest, description: "Description", searchKeywords: ["women loafers"],
    })))!;
    expect(draftCopyTitleLength((await accepted.generateCopy(evidence)).title))
      .toBe(maxDraftCopyTitleLength);

    const tooLong = `${longest}a`;
    const rejected = createDraftCopyAi(config(), vi.fn(async () => content({
      title: tooLong, description: "Description", searchKeywords: ["women loafers"],
    })))!;
    await expect(rejected.generateCopy(evidence)).rejects.toMatchObject({
      code: "title_too_long",
      retryable: true,
    });
  });

  test("rewrites a conflicting toe shape and filler, and accepts a verified 3-segment title within 100-145 characters", async () => {
    const longTitle = "Women's Almond-Toe Double Buckle Strap Riding Boots, Knee-High Side-Zip Low Block Heel Tall Boots, Classic Equestrian Streetwear";
    expect(draftCopyTitleLength(longTitle)).toBeGreaterThanOrEqual(100);
    expect(draftCopyTitleLength(longTitle)).toBeLessThanOrEqual(145);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => content({
        title: "Women's Square-Toe Knee-High Boots, Everyday Styling",
        description: "A pair of tall boots with a side zip.",
        searchKeywords: ["square toe boots", "everyday styling"],
      }))
      .mockImplementationOnce(async () => content({
        title: longTitle,
        description: "Finish a layered look with these tall riding boots.\n• Almond toe with double buckle straps\n• Side zipper and low block heels\n• Textured outsole",
        searchKeywords: ["riding boots", "almond toe boots", "knee high boots"],
      }));
    const ai = createDraftCopyAi(config(), fetchImpl)!;
    const result = await ai.generateCopy({
      ...evidence,
      sourceTitle: "方头皮鞋双搭扣",
      standardCategoryId: "women-apparel.coats",
      sourceParameters: [{ name: "鞋头形状", value: "方头" }],
      visualBrief: {
        productPositioning: "almond toe riding boots",
        silhouetteAndDetails: ["knee-high shaft", "double buckle strap", "side zip", "low block heel", "textured outsole"],
      },
    });

    expect(result.title).toBe(longTitle);
    expect(result.searchKeywords).not.toContain("square toe boots");
    const request = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body)) as {
      messages: Array<{ content: string }>;
    };
    const rewritePrompt = request.messages[0]!.content;
    expect(rewritePrompt).toContain("鞋头形状与实拍冲突");
    expect(rewritePrompt).toContain("标题前 60 字符遗漏实拍确认的细分鞋型 Riding Boots");
    expect(rewritePrompt).toContain("标题或关键词含泛化场景词");
  });

  test("refuses empty or malformed generations", async () => {
    const cases = [
      { payload: { title: "   ", description: "Description", searchKeywords: ["k1"] }, code: "empty_title" },
      { payload: { title: "Title", description: "  ", searchKeywords: ["k1"] }, code: "empty_description" },
      { payload: { title: "Title", description: "Description", searchKeywords: [] }, code: "invalid_keywords" },
      { payload: { title: "Title" }, code: "invalid_content" },
    ];
    for (const item of cases) {
      const ai = createDraftCopyAi(config(), vi.fn(async () => content(item.payload)))!;
      await expect(ai.generateCopy(evidence)).rejects.toMatchObject({ code: item.code });
    }
    const notJson = createDraftCopyAi(config(), vi.fn(async () => completion({
      choices: [{ message: { content: "sorry, I cannot" } }],
    })))!;
    await expect(notJson.generateCopy(evidence)).rejects.toMatchObject({ code: "invalid_json" });
  });

  test("fails fast on authentication errors and retries rate limits and server errors", async () => {
    const unauthorized = createDraftCopyAi(config(), vi.fn(async () => completion({}, 401)))!;
    await expect(unauthorized.generateCopy(evidence)).rejects.toMatchObject({
      code: "provider_unauthorized",
      retryable: false,
    });

    const rateLimited = createDraftCopyAi(
      config({ fallbackModels: ["fallback-model"] }),
      vi.fn()
        .mockResolvedValueOnce(completion({}, 429))
        .mockResolvedValueOnce(content({
          title: "Fallback title",
          description: "Fallback description.",
          searchKeywords: ["women shoes"],
        })),
    )!;
    expect(await rateLimited.generateCopy(evidence)).toMatchObject({
      model: "fallback-model",
      title: "Fallback title",
    });

    const serverError = createDraftCopyAi(config(), vi.fn(async () => completion({}, 500)))!;
    await expect(serverError.generateCopy(evidence)).rejects.toMatchObject({
      code: "provider_error",
      retryable: true,
    });
  });

  test("strips thinking blocks and instructs the model to cover title modifiers without shipping or origin leaks", async () => {
    let promptBody = "";
    const boundary = createDraftCopyAi(config(), vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      promptBody = String(init?.body ?? "");
      return completion({
        choices: [{
          message: {
            content: "<think>analyzing 1688 title</think>\n" + JSON.stringify({
              title: "Women's Fluffy Faux Fur Platform Wedge Slides, Open-Toe Cozy House Slippers for Indoor & Outdoor",
              description: "Slip into cloud-like warmth with these plush open-toe platform slides.\n• Fluffy faux fur upper\n• Cozy indoor outdoor comfort",
              searchKeywords: ["fluffy slippers", "open toe slides", "faux fur house slippers", "platform wedge slides", "cozy fuzzy slippers", "indoor outdoor slippers"],
            }),
          },
        }],
      });
    }))!;

    const result = await boundary.generateCopy({
      ...evidence,
      sourceTitle: "居家鞋毛毛拖鞋大码柔软舒适外穿凉拖夏季沙滩凉鞋防滑2026新款",
      sourceParameters: [
        { name: "鞋面材质", value: "毛绒" },
        { name: "拖鞋种类", value: "套趾拖鞋" },
      ],
      visualTags: ["fluffy fur", "open toe", "platform wedge"],
      visualBrief: {
        productPositioning: "fluffy faux fur platform wedge slides",
        silhouetteAndDetails: ["plush strap", "chunky platform wedge sole"],
        wearingOccasions: ["indoor lounging"],
        misleadingSourceTerms: ["2026新款", "夏季沙滩凉鞋"],
      },
    });

    expect(promptBody).toContain("100-145");
    expect(promptBody).toContain("fluffy faux fur platform wedge slides");
    expect(promptBody).toContain("夏季沙滩凉鞋");
    expect(promptBody).toContain("实拍明确的厚底坡跟（platform wedge）按外观写");
    expect(promptBody).toContain("ships within");
    expect(result.title).toContain("Fluffy");
    expect(result.searchKeywords.length).toBeGreaterThanOrEqual(6);
  });

  test("rewrites fluffy slippers with summer/beach conflict, redundant Shoes, unconfirmed Plus Size, and keyword stuffing", async () => {
    const prompts: string[] = [];
    const fetchRewrite = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ content?: string }> };
      prompts.push(body.messages?.[0]?.content ?? "");
      if (prompts.length === 1) {
        return content({
          title: "Women's Fluffy Open Toe Platform Slip-On Slippers Summer Beach Comfortable Non-Slip Plus Size Shoes",
          description: "Soft plush platform slippers for home.",
          searchKeywords: ["fluffy platform slippers", "summer beach slippers"],
        });
      }
      return content({
        title: "Women's Fluffy Faux Fur Platform Wedge Slides, Open-Toe Cozy Slip-On House Slippers",
        description: "Slip into effortless warmth.\n• Fluffy faux fur upper with platform wedge sole\n• Cozy indoor and outdoor wear",
        searchKeywords: ["fluffy platform slippers", "faux fur wedge slides"],
      });
    });

    const ai = createDraftCopyAi(config(), fetchRewrite)!;
    const result = await ai.generateCopy({
      ...evidence,
      sourceTitle: "厚底毛毛拖鞋女外穿夏季沙滩防滑大码增高拖鞋",
      sourceParameters: [{ name: "鞋面材质", value: "毛绒" }],
      variantValues: ["black", "36", "37", "38", "39"],
      visualTags: ["fluffy faux fur", "open toe", "platform wedge"],
    });

    expect(fetchRewrite).toHaveBeenCalledTimes(2);
    expect(prompts[1]).toContain("Summer / Beach / Pool / Shower");
    expect(prompts[1]).toContain("冗余的泛词 Shoes");
    expect(prompts[1]).toContain("移除无证据的 Plus Size");
    expect(prompts[1]).toContain("无标点平铺堆砌");
    expect(result.title).toBe("Women's Fluffy Faux Fur Platform Wedge Slides, Open-Toe Cozy Slip-On House Slippers");
  });

  test("allows Plus Size in title when confirmed variant sizes include extended sizes", async () => {
    const fetchImpl = vi.fn(async () => content({
      title: "Women's Fluffy Faux Fur Platform Slippers, Open-Toe Cozy Plus Size House Slides",
      description: "Warm plush slippers.\n• Available through EU 44",
      searchKeywords: ["fluffy platform slippers", "plus size fuzzy slides"],
    }));
    const ai = createDraftCopyAi(config(), fetchImpl)!;
    const result = await ai.generateCopy({
      ...evidence,
      variantValues: ["black", "38", "40", "42", "43", "44"],
      sourceParameters: [{ name: "鞋面材质", value: "毛绒" }],
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.title).toContain("Plus Size");
  });

  test("uses popular searches as the primary source for shoe titles and keywords on generation and rewrite", async () => {
    const prompts: string[] = [];
    const fetchRewrite = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ content?: string }> };
      prompts.push(body.messages?.[0]?.content ?? "");
      if (prompts.length === 1) {
        return content({
          title: "Women's Black Wide Calf Genuine Leather Knee-High Boots Clearance",
          description: "Warm UGG style riding boots.",
          searchKeywords: ["black boots", "boots for women clearance"],
        });
      }
      return content({
        title: "Women's Black Buckle Strap Knee-High Riding Boots, Low Block Heel Side Zip Tall Boots",
        description: "Anchor your wardrobe with these timeless knee-high riding boots.\n• Dual buckle straps and full-length side zip\n• Steady low block heel for daily styling",
        searchKeywords: ["knee high riding boots", "black boots for women", "buckle strap tall boots"],
      });
    });

    const ai = createDraftCopyAi(config(), fetchRewrite)!;
    const result = await ai.generateCopy({
      ...evidence,
      standardCategoryId: "women-shoes.knee-high-boots",
      sourceCategoryPath: ["女鞋", "靴子", "及膝靴"],
      sourceTitle: "黑色搭扣侧拉链及膝骑士靴低粗跟秋冬长筒靴",
      sourceParameters: [{ name: "鞋面材质", value: "PU" }],
      variantValues: ["black", "36", "37", "38", "39"],
      visualTags: ["knee-high", "buckle strap", "side zip", "low block heel"],
    });

    expect(fetchRewrite).toHaveBeenCalledTimes(2);
    for (const prompt of prompts) {
      expect(prompt).toMatch(/标题与搜索关键词（searchKeywords）.*以热门搜索为主/);
      expect(prompt).toMatch(/热门搜索词（Popular Searches，主要选词来源）：[^\n]*boots for women/);
      expect(prompt).toMatch(/飙升搜索词（Fast-Growing Searches，仅供趋势参考）：[^\n]*cowgirl boots women/);
      expect(prompt).toContain("搜索热度都相近时，才参考飙升榜");
      expect(prompt).toContain("热门榜没有贴切词时，用准确的鞋型和属性词");
    }
    expect(prompts[0]).toContain("Black");
    expect(prompts[1]).toContain("UGG");
    expect(prompts[1]).toContain("clearance");
    expect(prompts[1]).toContain("Wide Calf");
    expect(prompts[1]).toContain("Genuine Leather");
    expect(result.title).toBe(
      "Women's Black Buckle Strap Knee-High Riding Boots, Low Block Heel Side Zip Tall Boots",
    );
  });

  test("allows up to 2 commas for 3-segment shoe titles and rewrites titles with 3+ commas", async () => {
    const prompts: string[] = [];
    const fetchRewrite = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ content?: string }> };
      prompts.push(body.messages?.[0]?.content ?? "");
      if (prompts.length === 1) {
        return content({
          title: "Women's Black Riding Boots, Round Toe, Low Block Heel, Side Zip, Tall Boots",
          description: "Knee-high riding boots with a side zipper.",
          searchKeywords: ["riding boots", "black tall boots"],
        });
      }
      return content({
        title: "Women's Black Buckle Strap Riding Boots, Round-Toe Side-Zip Low Block Heel Tall Boots, Classic Equestrian Style",
        description: "Knee-high riding boots with buckle straps and a side zipper.",
        searchKeywords: ["riding boots", "black tall boots"],
      });
    });

    const ai = createDraftCopyAi(config(), fetchRewrite)!;
    const result = await ai.generateCopy({
      ...evidence,
      standardCategoryId: "women-shoes.knee-high-boots",
      sourceCategoryPath: ["女鞋", "靴子", "及膝靴"],
      sourceTitle: "黑色圆头搭扣侧拉链骑士靴",
    });

    expect(fetchRewrite).toHaveBeenCalledTimes(2);
    expect(prompts[1]).toContain("标题最多使用 2 个自然逗号");
    expect(result.title).toBe(
      "Women's Black Buckle Strap Riding Boots, Round-Toe Side-Zip Low Block Heel Tall Boots, Classic Equestrian Style",
    );
  });

  test("rewrites empty lead-in adjectives, awkward surface/closure jargon, and noun-less 2nd segments across shoe types", async () => {
    const prompts: string[] = [];
    const fetchRewrite = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ content?: string }> };
      prompts.push(body.messages?.[0]?.content ?? "");
      if (prompts.length === 1) {
        return content({
          title: "Women's Stylish Mid-Calf Boots, Round Toe Low Heel Lace-Up, Sueded Texture Daily Wear",
          description: "Mid-calf boots with a round toe and back tie detail.",
          searchKeywords: ["mid calf boots", "slouchy boots"],
        });
      }
      return content({
        title: "Women's Black Faux Suede Slouchy Mid-Calf Boots, Round-Toe Back Lace-Up Flat Heel Pull-On Tall Boots, Minimalist Streetwear",
        description: "Soft faux suede slouchy mid-calf boots with a back lace-up collar.\n• Round toe and flat rubber heel\n• Easy pull-on shaft with back tie detail",
        searchKeywords: ["black mid calf boots", "faux suede slouchy boots", "pull on tall boots"],
      });
    });

    const ai = createDraftCopyAi(config(), fetchRewrite)!;
    const result = await ai.generateCopy({
      ...evidence,
      standardCategoryId: "women-shoes.mid-calf-boots",
      sourceCategoryPath: ["女鞋", "靴子", "中筒靴"],
      sourceTitle: "黑色绒面堆堆靴中筒平底后系带长靴",
      variantValues: ["black", "37", "38", "39"],
      visualTags: ["black", "faux suede", "slouchy", "round toe", "flat heel", "back lace-up"],
    });

    expect(fetchRewrite).toHaveBeenCalledTimes(2);
    expect(prompts[1]).toContain("空洞形容词");
    expect(prompts[1]).toContain("非搜索习惯的生硬表述");
    expect(prompts[1]).toContain("标题第二段缺少贴合实物的同义鞋类大词");
    expect(result.title).toBe(
      "Women's Black Faux Suede Slouchy Mid-Calf Boots, Round-Toe Back Lace-Up Flat Heel Pull-On Tall Boots, Minimalist Streetwear",
    );
  });

  test("flags Fall & Winter on non-thermal boots and triggers a zero-temperature rewrite", async () => {
    const nonThermalEvidence: DraftCopyEvidence = {
      ...evidence,
      standardCategoryId: "women-shoes.boots",
      sourceCategoryPath: ["女鞋", "靴子", "短靴"],
      sourceTitle: "2025/2026新款秋冬法式尖头猫跟短靴切尔西靴",
      sourceParameters: [
        { name: "鞋面材质", value: "PU" },
        { name: "是否加绒", value: "否" },
      ],
      variantValues: ["black", "36", "37", "38"],
      visualBrief: {
        productPositioning: "black pointed-toe kitten heel ankle boots",
        silhouetteAndDetails: ["side zip", "low kitten heel"],
      },
    };
    const seasonalIssues = inspectWomenShoesSeoIssues({
      title: "Women's Black Pointed-Toe Kitten Heel Ankle Boots, Side-Zip Dress Booties, Fall & Winter Daily Wear",
      description: "Sleek pointed-toe ankle boots with a side zipper.",
      searchKeywords: ["kitten heel ankle boots", "black dress booties"],
    }, nonThermalEvidence);
    expect(seasonalIssues.join("\n")).toContain("Fall & Winter / Winter");

    const temperatures: number[] = [];
    const fetchRewrite = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        temperature: number;
        messages?: Array<{ content?: string }>;
      };
      temperatures.push(body.temperature);
      if (temperatures.length === 1) {
        return content({
          title: "Women's Black Pointed-Toe Kitten Heel Ankle Boots, Side-Zip Dress Booties, Fall & Winter Daily Wear",
          description: "Sleek pointed-toe ankle boots with a side zipper.",
          searchKeywords: ["kitten heel ankle boots", "black dress booties"],
        });
      }
      return content({
        title: "Women's Black Pointed-Toe Kitten Heel Ankle Boots, Side-Zip Dress Booties, Date Night & Office Wear",
        description: "Sleek pointed-toe ankle boots with a side zipper.",
        searchKeywords: ["kitten heel ankle boots", "black dress booties"],
      });
    });

    const ai = createDraftCopyAi(config(), fetchRewrite)!;
    const result = await ai.generateCopy(nonThermalEvidence);
    expect(temperatures).toEqual([initialDraftCopyTemperature, 0]);
    expect(result.title).toBe(
      "Women's Black Pointed-Toe Kitten Heel Ankle Boots, Side-Zip Dress Booties, Date Night & Office Wear",
    );
    expect(result.promptVersion).toBe("draft-copy-v10");
  });

  test("allows Fall & Winter / Winter when visual brief or parameters confirm thermal warmth features", () => {
    const fleeceBootsEvidence: DraftCopyEvidence = {
      ...evidence,
      standardCategoryId: "women-shoes.boots",
      sourceCategoryPath: ["女鞋", "靴子", "雪地靴"],
      sourceTitle: "厚底加绒雪地靴",
      sourceParameters: [{ name: "内里材质", value: "人造短毛绒" }],
      visualBrief: {
        productPositioning: "chestnut fleece-lined snow boots",
        silhouetteAndDetails: ["plush shearling collar", "platform sole"],
      },
    };
    expect(inspectWomenShoesSeoIssues({
      title: "Women's Chestnut Fleece-Lined Snow Boots, Round-Toe Platform Winter Boots, Fall & Winter Cozy Wear",
      description: "Plush fleece lining keeps feet warm.",
      searchKeywords: ["fleece lined snow boots", "winter platform boots"],
    }, fleeceBootsEvidence)).toEqual([]);

    const paramOnlyThermalEvidence: DraftCopyEvidence = {
      ...evidence,
      standardCategoryId: "women-shoes.boots",
      sourceParameters: [{ name: "内里", value: "加绒" }],
    };
    expect(inspectWomenShoesSeoIssues({
      title: "Women's Black Chelsea Boots, Lug Sole Pull-On Winter Boots, Fall & Winter",
      description: "Warm lined Chelsea boots.",
      searchKeywords: ["winter chelsea boots", "fleece lined boots"],
    }, paramOnlyThermalEvidence)).toEqual([]);
  });

  test("cleans seasonal and year marketing noise from 1688 sourceTitle without harming style terms", () => {
    expect(cleanSourceTitleSeasonalNoise("2025/2026新款秋冬新款黑色搭扣骑士靴长筒靴")).toBe("黑色搭扣骑士靴长筒靴");
    expect(cleanSourceTitleSeasonalNoise("秋冬季法式平底单鞋春秋款玛丽珍四季乐福鞋")).toBe("法式平底单鞋玛丽珍乐福鞋");
    expect(cleanSourceTitleSeasonalNoise("2026新款冬季加绒保暖雪地靴女短筒棉靴")).toBe("加绒保暖雪地靴女短筒棉靴");
    expect(cleanSourceTitleSeasonalNoise("黑色搭扣侧拉链及膝骑士靴低粗跟秋冬长筒靴")).toBe("黑色搭扣侧拉链及膝骑士靴低粗跟长筒靴");

    const prompt = draftCopyPrompt({
      ...evidence,
      standardCategoryId: "women-shoes.boots",
      sourceCategoryPath: ["女鞋", "靴子", "骑士靴"],
      sourceTitle: "2025/2026新款秋冬新款黑色搭扣骑士靴",
    });
    expect(prompt).toContain("1688 原标题：黑色搭扣骑士靴");
    expect(prompt).not.toContain("1688 原标题：2025/2026新款秋冬新款");
    expect(prompt).toContain("允许直接 2 段收尾");
    expect(getWomenShoesSeoProfile("boots").fewShotExample).not.toContain("Fall & Winter Daily Wear");
  });

  test("rewrites unnatural literal translation calques once and fails if calques persist", async () => {
    const fetchRewrite = vi.fn()
      .mockResolvedValueOnce(content({
        title: "Women's Fluffy Home Shoes Outdoor Wear Slippers 2026 New",
        description: "Soft slippers for women.",
        searchKeywords: ["home shoes"],
      }))
      .mockResolvedValueOnce(content({
        title: "Women's Fluffy Open-Toe House Slippers, Cozy Faux Fur Indoor Outdoor Slides",
        description: "Slip into effortless warmth.\n• Plush open-toe strap\n• Textured outsole",
        searchKeywords: ["fluffy house slippers", "faux fur slides"],
      }));
    const ai = createDraftCopyAi(config(), fetchRewrite)!;
    const rewritten = await ai.generateCopy(evidence);
    expect(fetchRewrite).toHaveBeenCalledTimes(2);
    expect(rewritten.title).toContain("House Slippers");

    const alwaysCalque = createDraftCopyAi(
      config({ fallbackModels: [] }),
      vi.fn(async () => content({
        title: "Women's Fluffy Home Shoes 2026 New",
        description: "Soft home shoes.",
        searchKeywords: ["home shoes"],
      })),
    )!;
    await expect(alwaysCalque.generateCopy(evidence)).rejects.toMatchObject({
      code: "unnatural_translation_copy",
      retryable: true,
    });
  });

  test("stays disabled until a key is configured, falls back to shared AI keys, and pins the model by default", () => {
    expect(readDraftCopyAiConfig({})).toBeUndefined();
    expect(readDraftCopyAiConfig({ DRAFT_COPY_AI_API_KEY: "key" })).toBeUndefined();
    expect(readDraftCopyAiConfig({
      DRAFT_COPY_AI_API_KEY: "key",
      DRAFT_COPY_AI_BASE_URL: "https://copy.example/v1",
    })).toMatchObject({
      provider: "commandcode",
      model: "commandcode/deepseek-v4.1-flash",
      maxAttempts: 3,
      concurrency: 3,
    });
    expect(readDraftCopyAiConfig({
      ZHIPU_API_KEY: "zhipu-key",
      ZHIPU_VISION_MODEL: "glm-4.6v-flash",
    })).toMatchObject({
      provider: "zhipu",
      apiKey: "zhipu-key",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: "glm-4.6v-flash",
    });
    expect(readDraftCopyAiConfig({
      VISION_API_KEY: "vision-key",
      DRAFT_COPY_AI_MODEL: "custom/text-model",
    })).toMatchObject({
      provider: "modelscope",
      apiKey: "vision-key",
      model: "custom/text-model",
    });
  });
});
