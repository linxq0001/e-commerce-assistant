import { describe, expect, test, vi } from "vitest";
import {
  createSelectionVlmReviewer,
  parseVlmJson,
  readSelectionVlmConfig,
} from "../src/auto-selection-vlm.js";

describe("auto selection VLM reviewer", () => {
  test("rejects partial or invalid verdicts without treating them as low risk", () => {
    expect(() => parseVlmJson("{}")).toThrow("valid comparison verdict");
    expect(() => parseVlmJson('{"matchLevel":"exact","ipRisk":"unknown","visualQuality":"good","diffDirection":"neutral"}'))
      .toThrow("valid comparison verdict");
  });

  test("reads config with SELECTION_VLM_* > VISION_* > ZHIPU_* priority", () => {
    expect(readSelectionVlmConfig({})).toBeUndefined();

    expect(readSelectionVlmConfig({
      VISION_PROVIDER: "deepseek",
      VISION_API_KEY: "text-key",
      VISION_MODEL: "deepseek-flash",
      ZHIPU_API_KEY: "vision-key",
    })).toMatchObject({ provider: "zhipu", model: "glm-4.6v-flash" });


    expect(
      readSelectionVlmConfig({
        ZHIPU_API_KEY: "z-key",
        ZHIPU_VISION_MODEL: "glm-4.6v-flash",
      }),
    ).toMatchObject({
      provider: "zhipu",
      apiKey: "z-key",
      model: "glm-4.6v-flash",
    });

    expect(
      readSelectionVlmConfig({
        ZHIPU_API_KEY: "z-key",
        VISION_API_KEY: "v-key",
        VISION_PROVIDER: "modelscope",
        VISION_BASE_URL: "https://api-inference.modelscope.cn/v1/",
        VISION_MODEL: "Qwen/Qwen3-VL-8B-Instruct",
        VISION_FALLBACK_MODELS: "backup-vl-1, backup-vl-2",
      }),
    ).toMatchObject({
      provider: "modelscope",
      apiKey: "v-key",
      baseUrl: "https://api-inference.modelscope.cn/v1",
      model: "Qwen/Qwen3-VL-8B-Instruct",
      fallbackModels: ["backup-vl-1", "backup-vl-2"],
    });

    expect(
      readSelectionVlmConfig({
        VISION_API_KEY: "v-key",
        SELECTION_VLM_API_KEY: "s-key",
        SELECTION_VLM_BASE_URL: "https://custom.vlm/v1",
        SELECTION_VLM_MODEL: "custom-vl",
      }),
    ).toMatchObject({
      apiKey: "s-key",
      baseUrl: "https://custom.vlm/v1",
      model: "custom-vl",
    });
  });

  test("parses JSON inside markdown fences and falls back cleanly on model errors", async () => {
    const parsed = parseVlmJson([
      "```json",
      JSON.stringify({
        matchLevel: "close_variant",
        ipRisk: "medium",
        ipRiskNote: "鞋扣造型与某轻奢品牌略接近",
        visualQuality: "good",
        diffDirection: "upgrade",
        diffPoints: ["鞋头更圆润百搭", "鞋垫带加厚回弹层"],
        summary: "版型微创新且质感更佳",
      }),
      "```",
    ].join("\n"));
    expect(parsed).toEqual({
      ipRisk: "medium",
      ipRiskNote: "鞋扣造型与某轻奢品牌略接近",
      visualQuality: "good",
      diffDirection: "upgrade",
      diffPoints: ["鞋头更圆润百搭", "鞋垫带加厚回弹层"],
      summary: "版型微创新且质感更佳",
      matchLevel: "close_variant",
      matchNote: "",
    });

    const parsedMismatch = parseVlmJson(
      JSON.stringify({
        ipRisk: "none",
        ipRiskNote: "无侵权风险",
        visualQuality: "good",
        diffDirection: "downgrade",
        diffPoints: ["鞋头明显不同"],
        summary: "并非同款",
        matchLevel: "mismatch",
        matchNote: "竞品是尖头细跟，1688是圆头平底",
      }),
    );
    expect(parsedMismatch).toMatchObject({
      matchLevel: "mismatch",
      matchNote: "竞品是尖头细跟，1688是圆头平底",
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("rate limit", { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    matchLevel: "close_variant",
                    ipRisk: "none",
                    ipRiskNote: "无明显侵权特征",
                    visualQuality: "acceptable",
                    diffDirection: "neutral",
                    diffPoints: ["跟高基本一致"],
                    summary: "标准平替款",
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    const reviewer = createSelectionVlmReviewer(
      {
        provider: "test",
        apiKey: "secret",
        baseUrl: "https://mock.vlm/v1",
        model: "primary-vl",
        fallbackModels: ["fallback-vl"],
        timeoutMs: 5000,
      },
      fetchMock,
    );

    const res = await reviewer.compare({
      competitorTitle: "Women Flats",
      competitorPriceUsd: 24,
      competitorImageUrl: "https://img.example.com/shein.jpg",
      supplierTitle: "芭蕾平底单鞋",
      supplierImageUrl: "https://img.example.com/1688.jpg",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res).toMatchObject({
      status: "completed",
      model: "fallback-vl",
      ipRisk: "none",
      diffDirection: "neutral",
      summary: "标准平替款",
    });

    const errorFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error("network timeout"));
    const failingReviewer = createSelectionVlmReviewer(
      {
        provider: "test",
        apiKey: "secret",
        baseUrl: "https://mock.vlm/v1",
        model: "primary-vl",
        fallbackModels: [],
        timeoutMs: 5000,
      },
      errorFetch,
    );
    const errRes = await failingReviewer.compare({
      competitorTitle: "Women Flats",
      competitorPriceUsd: 24,
      competitorImageUrl: "https://img.example.com/shein.jpg",
      supplierTitle: "芭蕾平底单鞋",
      supplierImageUrl: "https://img.example.com/1688.jpg",
    });
    expect(errRes).toMatchObject({
      status: "error",
      model: "primary-vl",
      error: "network timeout",
    });
  });
});
