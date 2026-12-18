import { describe, expect, test, vi } from "vitest";
import { createShopmellColorAiMatcher, readShopmellBindAiConfig, translateShopmellTitle } from "../src/shopmell-bind-ai.js";
import {
  buildHistoricalColorSlugMap,
  matchShopmellCandidate,
  normalizeSize,
  parseCandidateSku,
  parseOrderItemSpec,
  type ShopmellCandidateSku,
} from "../src/shopmell-product-matcher.js";

test.each(["invalid title", "request failure"])("translates with the configured Zhipu fallback after %s", async (failure) => {
  vi.stubEnv("LOGISTICS_BIND_AI_API_KEY", "");
  vi.stubEnv("CATEGORY_AI_API_KEY", "");
  vi.stubEnv("VISION_API_KEY", "");
  vi.stubEnv("ZHIPU_API_KEY", "test-key");
  vi.stubEnv("ZHIPU_VISION_MODEL", "primary");
  vi.stubEnv("ZHIPU_VISION_FALLBACK_MODELS", "fallback");
  const post = vi.fn<typeof fetch>().mockResolvedValueOnce(failure === "invalid title"
    ? Response.json({ choices: [{ message: { content: "灰色短靴" } }] })
    : new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "Gray Ankle Boots" } }] }));
  vi.stubGlobal("fetch", post);
  try {
    await expect(translateShopmellTitle("灰色短靴")).resolves.toBe("Gray Ankle Boots");
    expect(post.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).model)).toEqual(["primary", "fallback"]);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

describe("ShopMell product SKU parser and matcher", () => {
  test("normalizes common print descriptions while keeping distinct animal patterns separate", async () => {
    const order = parseOrderItemSpec("988318946559 - Zebra Print-CN43")!;
    const zebra = { spsku: "zebra", sku0: "988318946559_banmawen_43", specText: "斑马纹-43" };
    const leopard = { spsku: "leopard", sku0: "988318946559_baowen_43", specText: "豹纹-43" };
    await expect(matchShopmellCandidate(order, [leopard, zebra])).resolves.toMatchObject({ status: "matched", method: "deterministic_exact", candidate: zebra });
    await expect(matchShopmellCandidate(order, [leopard])).resolves.toMatchObject({ status: "unmatched", reasonCode: "color_unmatched" });
  });

  test("reuses the configured Zhipu service for unmapped colors", () => {
    expect(readShopmellBindAiConfig({ ZHIPU_API_KEY: "test", ZHIPU_VISION_MODEL: "test-model" }))
      .toMatchObject({ provider: "zhipu", model: "test-model" });
  });
  test("parses order item SKU variants and normalizes size prefixes", () => {
    expect(parseOrderItemSpec("829765886774 - Black-CN36")).toEqual({
      spu: "829765886774",
      colorRaw: "Black",
      sizeRaw: "CN36",
      normalizedSize: "36",
      rawSku: "829765886774 - Black-CN36",
    });

    expect(parseOrderItemSpec("829765886774-Black(黑色)-CN36")).toEqual({
      spu: "829765886774",
      colorRaw: "Black(黑色)",
      sizeRaw: "CN36",
      normalizedSize: "36",
      rawSku: "829765886774-Black(黑色)-CN36",
    });

    expect(parseOrderItemSpec("829765886774 - EUR39-Dark Brown")).toEqual({
      spu: "829765886774",
      colorRaw: "Dark Brown",
      sizeRaw: "EUR39",
      normalizedSize: "39",
      rawSku: "829765886774 - EUR39-Dark Brown",
    });

    expect(normalizeSize("CN36")).toBe("36");
    expect(normalizeSize("36码")).toBe("36");
  });

  test("parses candidate SKU0 and unordered spec strings", () => {
    expect(
      parseCandidateSku({
        spsku: "S407Y42252",
        sku0: "829765886774_heise_34",
        specText: "规格:黑色-34",
      }),
    ).toMatchObject({
      spu: "829765886774",
      sku0ColorSlug: "heise",
      specColor: "黑色",
      normalizedSize: "34",
    });

    expect(
      parseCandidateSku({
        spsku: "S407Y5QE27",
        sku0: "829765886774_heise_36",
        specText: "规格:36 -黑色",
      }),
    ).toMatchObject({
      spu: "829765886774",
      sku0ColorSlug: "heise",
      specColor: "黑色",
      normalizedSize: "36",
    });
  });

  test("matches Black-CN36 uniquely against heise/黑色-36 across brown & black candidates", async () => {
    const candidates: ShopmellCandidateSku[] = [
      { spsku: "S407Y42252", sku0: "829765886774_heise_34", specText: "规格:黑色-34" },
      { spsku: "S407Y5L5X8", sku0: "829765886774_heise_35", specText: "规格:35-黑色" },
      { spsku: "S407Y5QE27", sku0: "829765886774_heise_36", specText: "规格:36 -黑色" },
      { spsku: "S407Y417N0", sku0: "829765886774_zongse_36", specText: "规格:36 -棕色" },
    ];
    const parsed = parseOrderItemSpec("829765886774 - Black-CN36")!;
    const result = await matchShopmellCandidate(parsed, candidates);

    expect(result).toMatchObject({
      status: "matched",
      method: "deterministic_exact",
      candidate: {
        spsku: "S407Y5QE27",
        sku0: "829765886774_heise_36",
      },
    });
  });

  test("prefers exact subgroup match over broader group match and rejects true group ambiguity", async () => {
    const exactOverGroup: ShopmellCandidateSku[] = [
      { spsku: "SKU-A", sku0: "829765886774_zongse_36", specText: "规格:棕色-36" },
      { spsku: "SKU-B", sku0: "829765886774_kafeise_36", specText: "规格:咖啡色-36" },
    ];
    const parsed = parseOrderItemSpec("829765886774 - Brown-CN36")!;
    await expect(matchShopmellCandidate(parsed, exactOverGroup)).resolves.toMatchObject({
      status: "matched",
      method: "deterministic_exact",
      candidate: { sku0: "829765886774_zongse_36" },
    });

    const trueAmbiguous: ShopmellCandidateSku[] = [
      { spsku: "SKU-C", sku0: "829765886774_shenzong_36", specText: "规格:深棕色-36" },
      { spsku: "SKU-D", sku0: "829765886774_kafeise_36", specText: "规格:咖啡色-36" },
    ];
    await expect(matchShopmellCandidate(parsed, trueAmbiguous)).resolves.toMatchObject({
      status: "unmatched",
      reasonCode: "ambiguous",
    });
  });

  test("falls back to AI color matcher when deterministic mapping misses an unknown color", async () => {
    const candidates: ShopmellCandidateSku[] = [
      { spsku: "SKU-1", sku0: "829765886774_heise_36", specText: "规格:36 -黑色" },
      { spsku: "SKU-2", sku0: "829765886774_qingshui_36", specText: "规格:36 -青苔绿" },
    ];
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: '{"sku0":"829765886774_qingshui_36","reason":"Moss对应青苔绿"}',
            },
          },
        ],
      }),
    })) as unknown as typeof fetch;

    const aiMatcher = createShopmellColorAiMatcher(
      {
        provider: "test",
        apiKey: "test-key",
        baseUrl: "https://example.invalid/v1",
        model: "test-model",
        timeoutMs: 5_000,
        maxAttempts: 1,
      },
      fetchMock,
    );

    const parsed = parseOrderItemSpec("829765886774 - Moss-CN36")!;
    const result = await matchShopmellCandidate(parsed, candidates, aiMatcher);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      status: "matched",
      method: "ai",
      candidate: {
        sku0: "829765886774_qingshui_36",
      },
    });
  });

  test("ignores hallucinated AI sku0 not present in size-filtered candidates", async () => {
    const candidates: ShopmellCandidateSku[] = [
      { spsku: "SKU-1", sku0: "829765886774_heise_36", specText: "规格:36 -黑色" },
    ];
    const aiMatcher = vi.fn(async () => ({
      sku0: "829765886774_fake_36",
      reason: "guessed",
    }));

    const parsed = parseOrderItemSpec("829765886774 - Moss-CN36")!;
    const result = await matchShopmellCandidate(parsed, candidates, aiMatcher);

    expect(result).toMatchObject({
      status: "unmatched",
      reasonCode: "color_unmatched",
    });
  });

  test("strips material/finish modifiers such as Glossy and Matte before matching colors", async () => {
    const candidates: ShopmellCandidateSku[] = [
      { spsku: "S407Y8F3M7", sku0: "998713909346_molv_41", specText: "规格:41-墨绿" },
      { spsku: "S407Y9OLD8", sku0: "998713909346_jiuhong_41", specText: "规格:41-酒红" },
      { spsku: "S407Y7KTI6", sku0: "998713909346_heise_41", specText: "规格:41-黑色" },
    ];

    await expect(
      matchShopmellCandidate(parseOrderItemSpec("998713909346 - Glossy Dark Green-CN41")!, candidates),
    ).resolves.toMatchObject({
      status: "matched",
      method: "deterministic_exact",
      candidate: { sku0: "998713909346_molv_41" },
    });

    await expect(
      matchShopmellCandidate(parseOrderItemSpec("998713909346 - Glossy Burgundy-CN41")!, candidates),
    ).resolves.toMatchObject({
      status: "matched",
      method: "deterministic_exact",
      candidate: { sku0: "998713909346_jiuhong_41" },
    });
  });

  test("falls back to largest numeric size when size 48 is missing and smallest when size 32 is missing", async () => {
    const candidates: ShopmellCandidateSku[] = [
      { spsku: "SKU-B35", sku0: "988318946559_heise_35", specText: "规格:黑色-35" },
      { spsku: "SKU-B43", sku0: "988318946559_heise_43", specText: "规格:黑色-43" },
      { spsku: "SKU-W34", sku0: "988318946559_baise_34", specText: "规格:白色-34" },
      { spsku: "SKU-W45", sku0: "988318946559_baise_45", specText: "规格:白色-45" },
    ];

    // 48 missing -> pick largest size matching color (43 for Black, not 45 White).
    await expect(
      matchShopmellCandidate(parseOrderItemSpec("988318946559 - Black-CN48")!, candidates),
    ).resolves.toMatchObject({
      status: "matched",
      method: "deterministic_exact",
      candidate: { sku0: "988318946559_heise_43" },
      detail: expect.stringContaining("尺码 48 已按最大码 43"),
    });

    // 32 missing -> pick smallest size matching color (35 for Black, not 34 White).
    await expect(
      matchShopmellCandidate(parseOrderItemSpec("988318946559 - Black-EUR32")!, candidates),
    ).resolves.toMatchObject({
      status: "matched",
      method: "deterministic_exact",
      candidate: { sku0: "988318946559_heise_35" },
      detail: expect.stringContaining("尺码 32 已按最小码 35"),
    });

    // Other missing sizes (e.g. 38) should still fail as size_unmatched.
    await expect(
      matchShopmellCandidate(parseOrderItemSpec("988318946559 - Black-CN38")!, candidates),
    ).resolves.toMatchObject({
      status: "unmatched",
      reasonCode: "size_unmatched",
    });

    // Wrong color on size 48 should fail as color_unmatched rather than binding wrong color.
    await expect(
      matchShopmellCandidate(parseOrderItemSpec("988318946559 - Green-CN48")!, candidates),
    ).resolves.toMatchObject({
      status: "unmatched",
      reasonCode: "color_unmatched",
    });

    // 48 is itself the largest available size here.
    await expect(
      matchShopmellCandidate(
        parseOrderItemSpec("988318946559 - Black-CN48")!,
        [...candidates, { spsku: "SKU-B48", sku0: "988318946559_heise_48", specText: "规格:黑色-48" }],
      ),
    ).resolves.toMatchObject({
      status: "matched",
      method: "deterministic_exact",
      candidate: { sku0: "988318946559_heise_48" },
    });
  });
});

test.each([
  ["Black", "heise"],
  ["Angola Red", "angelahong"],
])("matches %s Long-sleeve to the long boot of the same color", async (color, slug) => {
  const candidates = [
    { spsku: "1", sku0: "1071309160225_heiseduantong_42", specText: "黑色短筒-42" },
    { spsku: "2", sku0: "1071309160225_heisechangtong_42", specText: "黑色长筒-42" },
    { spsku: "3", sku0: "1071309160225_angelahongduantong_42", specText: "安哥拉红短筒-42" },
    { spsku: "4", sku0: "1071309160225_angelahongchangtong_42", specText: "安哥拉红长筒-42" },
  ];
  const order = parseOrderItemSpec(`1071309160225 - ${color} Long-sleeve-CN48`)!;
  expect(await matchShopmellCandidate(order, candidates)).toMatchObject({
    status: "matched", candidate: { sku0: `1071309160225_${slug}changtong_42` },
  });
});

test.each([
  ["Black Upgraded Version", "黑色升级版"],
  ["Black Cross Strap", "黑色交叉带"],
  ["Glossy Dark Green", "亮皮墨绿"],
  ["Glossy Burgundy", "亮皮酒红"],
  ["Black Short-sleeve", "黑色短筒"],
])("matches composite specification %s", async (color, spec) => {
  const order = parseOrderItemSpec(`123456789012 - ${color}-CN41`)!;
  const candidate = { spsku: "1", sku0: "123456789012_a_41", specText: `${spec}-41` };
  expect(await matchShopmellCandidate(order, [candidate])).toMatchObject({ status: "matched", candidate });
});

test("never substitutes a short boot for a long boot even during size fallback", async () => {
  const order = parseOrderItemSpec("1071309160225 - Black Long-sleeve-CN48")!;
  const short = { spsku: "1", sku0: "1071309160225_heiseduantong_42", specText: "黑色短筒-42" };
  const long = { spsku: "2", sku0: "1071309160225_heisechangtong_41", specText: "" };
  const ai = vi.fn().mockResolvedValue({ sku0: short.sku0 });
  expect(await matchShopmellCandidate(order, [short, long], ai)).toMatchObject({ status: "matched", candidate: long });
  expect(await matchShopmellCandidate(order, [short], ai)).toMatchObject({ status: "unmatched" });
  expect(ai).not.toHaveBeenCalled();
});

test("limits AI to the effective fallback size and same SPU", async () => {
  const order = parseOrderItemSpec("1071309160225 - Midnight Mist-CN48")!;
  const candidate = { spsku: "1", sku0: "1071309160225_a_42", specText: "午夜雾-42" };
  const ai = vi.fn().mockResolvedValue({ sku0: candidate.sku0 });
  expect(await matchShopmellCandidate(order, [
    candidate,
    { spsku: "2", sku0: "1071309160225_a_41", specText: "午夜雾-41" },
    { spsku: "3", sku0: "999999999999_a_42", specText: "午夜雾-42" },
  ], ai)).toMatchObject({ status: "matched", method: "ai", candidate });
  expect(ai).toHaveBeenCalledWith(expect.objectContaining({ orderSize: "42", candidates: [candidate] }));
});

test.each([["32", "31"], ["48", "50"]])("treats %s as an extreme even when that size exists", async (size, target) => {
  const order = parseOrderItemSpec(`1071309160225 - Black-CN${size}`)!;
  const candidates = ["31", "32", "48", "50"].map((value) => ({
    spsku: value, sku0: `1071309160225_heise_${value}`, specText: `黑色-${value}`,
  }));
  expect(await matchShopmellCandidate(order, candidates)).toMatchObject({
    status: "matched", candidate: { spsku: target },
  });
});

test.each([["48", "41", "45"], ["32", "36", "33"]])("retains each new variant's own extreme for %s", async (size, target, other) => {
  const order = parseOrderItemSpec(`123456789012 - Black (Pearl Loop)-CN${size}`)!;
  const make = (label: string, value: string, slug: string) => ({
    spsku: slug + value, sku0: `123456789012_${slug}_${value}`, specText: `${label}-${value}`,
  });
  const pearl = make("黑色（珍珠环）", target, "a");
  const plain = make("黑色", other, "heise");
  const ai = vi.fn().mockResolvedValue({ sku0: pearl.sku0 });
  const result = await matchShopmellCandidate(order, [plain, make("黑色（珍珠环）", "38", "a"), pearl], ai);
  expect(result).toMatchObject({ status: "matched", method: "ai", candidate: pearl });
  expect(ai.mock.calls[0]![0].candidates).toEqual(expect.arrayContaining([plain, pearl]));
  expect(ai.mock.calls[0]![0].candidates).toHaveLength(2);
  expect(result.detail).toContain(target);
});

test("recognizes shared product descriptions without discarding distinct variants", async () => {
  const order = parseOrderItemSpec("123456789012 - Black-CN48")!;
  const candidates = ["黑色轻量版7厘米", "白色轻量版7厘米", "红色轻量版7厘米"].map((label, i) => ({
    spsku: String(i), sku0: `123456789012_${i}_${40+i}`, specText: `${label}-${40+i}`,
  }));
  expect(await matchShopmellCandidate(order, candidates)).toMatchObject({ status: "matched", candidate: candidates[0] });
  expect(await matchShopmellCandidate(order, [...candidates,
    { spsku: "4", sku0: "123456789012_4_43", specText: "黑色加绒版7厘米-43" },
  ])).toMatchObject({ status: "unmatched" });
});

test("different variants cannot break an ambiguity through their size ranges", async () => {
  const order = parseOrderItemSpec("123456789012 - Brown-CN48")!;
  expect(await matchShopmellCandidate(order, [
    { spsku: "1", sku0: "123456789012_kafeise_40", specText: "咖啡色-40" },
    { spsku: "2", sku0: "123456789012_shenzong_43", specText: "深棕-43" },
  ])).toMatchObject({ status: "unmatched", reasonCode: "ambiguous" });
});

test("uses confirmed warehouse abbreviations only for the approved SPU and variant set", async () => {
  const black = { spsku: "S407Y0M294", sku0: "1071309160225_heise_42", specText: "规格:42-黑色" };
  const wine = { spsku: "S407Y0J61E", sku0: "1071309160225_jiuhong_42", specText: "规格:42-酒红" };
  const candidates = [black, wine, { spsku: "3", sku0: "1071309160225_heise_35", specText: "规格:35 -黑色" }];
  const order = parseOrderItemSpec("1071309160225 - Black Long-sleeve-CN48")!;
  expect(await matchShopmellCandidate(order, candidates)).toMatchObject({ status: "matched", candidate: black });
  expect(await matchShopmellCandidate(parseOrderItemSpec("1071309160225 - Angola Red Long-sleeve-CN48")!, candidates))
    .toMatchObject({ status: "matched", candidate: wine });
  expect(await matchShopmellCandidate({ ...order, colorRaw: "Black Short-sleeve" }, candidates))
    .toMatchObject({ status: "unmatched" });
  expect(await matchShopmellCandidate({ ...order, spu: "999999999999" },
    candidates.map((item) => ({ ...item, sku0: item.sku0.replace(order.spu, "999999999999") }))))
    .toMatchObject({ status: "unmatched" });
  expect(await matchShopmellCandidate(order, [...candidates,
    { spsku: "4", sku0: "1071309160225_heiseduantong_42", specText: "黑色短筒-42" },
  ])).toMatchObject({ status: "unmatched" });
  expect(await matchShopmellCandidate(order, [wine], vi.fn().mockResolvedValue({ sku0: wine.sku0 })))
    .toMatchObject({ status: "unmatched" });
});

test("resolves same-family color ambiguity from unambiguous historical bindings", async () => {
  const order = parseOrderItemSpec("654846156691 - Brown-CN42")!;
  const candidates: ShopmellCandidateSku[] = [
    { spsku: "S1", sku0: "654846156691_kafei_42", specText: "咖啡-42" },
    { spsku: "S2", sku0: "654846156691_hongzong_42", specText: "红棕-42" },
  ];

  await expect(matchShopmellCandidate(order, candidates)).resolves.toMatchObject({
    status: "unmatched",
    reasonCode: "ambiguous",
  });

  const historicalColorSlugs = buildHistoricalColorSlugMap([
    { orderSku: "654846156691 - Brown-CN35", matchedSku0: "654846156691_kafei_35" },
    { orderSku: "654846156691 - Brown-CN38", matchedSku0: "654846156691_kafei_38" },
  ]);
  await expect(
    matchShopmellCandidate(order, candidates, undefined, { historicalColorSlugs }),
  ).resolves.toMatchObject({
    status: "matched",
    method: "deterministic_group",
    candidate: { sku0: "654846156691_kafei_42" },
    detail: expect.stringContaining("沿用历史绑定颜色映射"),
  });

  const conflictingHistory = buildHistoricalColorSlugMap([
    { orderSku: "654846156691 - Brown-CN35", matchedSku0: "654846156691_kafei_35" },
    { orderSku: "654846156691 - Brown-CN36", matchedSku0: "654846156691_hongzong_36" },
  ]);
  await expect(
    matchShopmellCandidate(order, candidates, undefined, { historicalColorSlugs: conflictingHistory }),
  ).resolves.toMatchObject({
    status: "unmatched",
    reasonCode: "ambiguous",
  });
});
