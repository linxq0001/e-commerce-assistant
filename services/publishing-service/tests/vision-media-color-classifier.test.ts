import { describe, expect, test } from "vitest";
import type { CollectedProduct } from "../src/collection-service-import.js";
import {
  classifyProductMediaWithVision,
  pendingVisionClassification,
  visionClassificationRequired,
  VisionClassifierError,
  VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
} from "../src/vision-media-color-classifier.js";
import {
  readVisionClassifierConfig,
  visionClassifierConfigurationId,
} from "../src/vision-classifier-config.js";

const config = {
  provider: "zhipu",
  apiKey: "test-key",
  baseUrl: "https://vision.example.test/v4",
  model: "glm-4.6v-flash",
  timeoutMs: 1_000,
  maxAttempts: 3,
};

const NOW = new Date("2026-09-09T00:00:00.000Z");

function collectedProduct(): CollectedProduct {
  const resource = (resourceId: string, role: string): CollectedProduct["resources"][number] => ({
    resourceId,
    kind: "image",
    role,
    skcId: role === "sku" ? resourceId.replace("-ref", "") : null,
    sourceUrl: "https://example.test/image.png",
    resourceRef: `${resourceId}.png`,
    localPath: `/tmp/${resourceId}.png`,
    mimeType: "image/png",
    sha256: resourceId,
    byteSize: 1,
    width: 64,
    height: 64,
  });
  return {
    sourceProductId: "source-1",
    archived: false,
    source: { platform: "1688", productId: "1688-1", canonicalUrl: "https://example.test/item" },
    title: { language: "zh-CN", text: "测试商品" },
    variants: {
      axes: [{
        code: "color",
        name: "颜色",
        values: [{ valueId: "red", label: "红色" }, { valueId: "blue", label: "蓝色" }],
      }],
      skus: [{
        sourceSkuId: "red-sku",
        enabled: true,
        selections: [{ axisCode: "color", valueId: "red" }],
        imageResourceIds: ["red-ref"],
      }, {
        sourceSkuId: "blue-sku",
        enabled: true,
        selections: [{ axisCode: "color", valueId: "blue" }],
        imageResourceIds: ["blue-ref"],
      }],
    },
    resources: [
      resource("red-ref", "sku"),
      resource("blue-ref", "sku"),
      resource("red-main", "main"),
      resource("blue-main", "main"),
      resource("detail-1", "detail"),
    ],
  };
}

function fetchReturning(payload: unknown, status = 200): typeof fetch {
  return async () => new Response(JSON.stringify(payload), { status });
}

const encodeStub = async (path: string): Promise<string> => `data:image/jpeg;base64,fake-${path}`;

describe("vision media color classifier", () => {
  test("classifies candidate images from the provider JSON", async () => {
    const result = await classifyProductMediaWithVision(collectedProduct(), config, {
      now: () => NOW,
      fetchImpl: fetchReturning({
        choices: [{
          message: {
            content: JSON.stringify({
              items: [
                { candidate: "c1", eligible: true, color: "red" },
                { candidate: "c2", eligible: true, color: "blue" },
                { candidate: "c3", eligible: true, color: "red" },
              ],
            }),
          },
        }],
      }),
      encodeImage: encodeStub,
    });
    expect(result.classification).toMatchObject({
      version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
      status: "ready",
      colorAxisCode: "color",
      method: "vision",
      provider: config.provider,
      model: config.model,
      configurationId: visionClassifierConfigurationId(config),
    });
    expect(result.assignments.get("red-main")).toBe("red");
    expect(result.assignments.get("blue-main")).toBe("blue");
    expect(result.assignments.get("detail-1")).toBe("red");
  });

  test("keeps an exact duplicate of a SKU reference in that SKU color", async () => {
    const product = collectedProduct();
    product.resources.find((resource) => resource.resourceId === "red-main")!.sha256 = "red-ref";

    const result = await classifyProductMediaWithVision(product, config, {
      now: () => NOW,
      fetchImpl: fetchReturning({
        choices: [{
          message: {
            content: JSON.stringify({
              items: [
                { candidate: "c1", eligible: true, color: "blue" },
                { candidate: "c2", eligible: true, color: "blue" },
                { candidate: "c3", eligible: true, color: "red" },
              ],
            }),
          },
        }],
      }),
      encodeImage: encodeStub,
    });

    expect(result.assignments.get("red-main")).toBe("red");
  });

  test("drops unknown colors and ineligible entries without failing", async () => {
    const result = await classifyProductMediaWithVision(collectedProduct(), config, {
      now: () => NOW,
      fetchImpl: fetchReturning({
        choices: [{
          message: {
            content: JSON.stringify({
              items: [
                { candidate: "c1", eligible: true, color: "not-a-color" },
                { candidate: "c2", eligible: false, color: "red" },
                { candidate: "c3", eligible: true, color: "blue" },
              ],
            }),
          },
        }],
      }),
      encodeImage: encodeStub,
    });
    expect(result.classification.status).toBe("ready");
    expect(result.assignments.size).toBe(1);
    expect(result.assignments.get("detail-1")).toBe("blue");
  });

  test("asks the provider to reject images that cannot represent one color", async () => {
    let prompt = "";
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: Array<{ type: string; text?: string }> }>;
      };
      prompt = body.messages[0]!.content.find(({ type }) => type === "text")?.text ?? "";
      return fetchReturning({
        choices: [{ message: { content: JSON.stringify({ items: [] }) } }],
      })(_url, init);
    };

    await classifyProductMediaWithVision(collectedProduct(), config, {
      now: () => NOW,
      fetchImpl,
      encodeImage: encodeStub,
    });

    expect(prompt).toContain("eligible");
    expect(prompt).toContain("两个或更多商品颜色规格");
    expect(prompt).toContain("只露出鞋底");
  });

  test("keeps the wearing-scene label the provider reports for each candidate", async () => {
    const result = await classifyProductMediaWithVision(collectedProduct(), config, {
      now: () => NOW,
      fetchImpl: fetchReturning({
        choices: [{
          message: {
            content: JSON.stringify({
              items: [
                { candidate: "c1", eligible: true, color: "red", scene: "worn" },
                { candidate: "c2", eligible: true, color: "blue", scene: "flat" },
                { candidate: "c3", eligible: true, color: "red", scene: "standing" },
              ],
            }),
          },
        }],
      }),
      encodeImage: encodeStub,
    });

    expect(result.scenes?.get("red-main")).toBe("worn");
    expect(result.scenes?.get("blue-main")).toBe("flat");
    // 无法识别的场景值不写入标注，也不影响颜色归属。
    expect(result.scenes?.has("detail-1")).toBe(false);
    expect(result.assignments.get("detail-1")).toBe("red");
  });

  test("keeps a retryable provider error when a fallback model rejects the request", async () => {
    const calledModels: string[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const model = (JSON.parse(String(init?.body)) as { model: string }).model;
      calledModels.push(model);
      // 主模型限流（可重试），回退模型因为图片数量上限直接拒绝（400）。
      return model === config.model
        ? new Response("rate limited", { status: 429 })
        : new Response(JSON.stringify({ error: { code: "1210" } }), { status: 400 });
    };

    await expect(classifyProductMediaWithVision(
      collectedProduct(),
      { ...config, fallbackModels: ["glm-4v-flash"] },
      { now: () => NOW, fetchImpl, encodeImage: encodeStub },
    )).rejects.toMatchObject({ code: "vision_rate_limited", retryable: true });
    expect(calledModels).toEqual([config.model, "glm-4v-flash"]);
  });

  test("marks products without a color axis as unsupported", async () => {
    const product = collectedProduct();
    product.variants.axes = [];
    const result = await classifyProductMediaWithVision(product, config, {
      now: () => NOW,
      fetchImpl: fetchReturning({ choices: [{ message: { content: "{}" } }] }),
      encodeImage: encodeStub,
    });
    expect(result.classification.status).toBe("unsupported");
    expect(result.assignments.size).toBe(0);
  });

  test("retries on rate limiting but rejects an invalid key", async () => {
    await expect(classifyProductMediaWithVision(collectedProduct(), config, {
      now: () => NOW,
      fetchImpl: fetchReturning({}, 429),
      encodeImage: encodeStub,
    })).rejects.toMatchObject({ code: "vision_rate_limited", retryable: true });
    await expect(classifyProductMediaWithVision(collectedProduct(), config, {
      now: () => NOW,
      fetchImpl: fetchReturning({}, 401),
      encodeImage: encodeStub,
    })).rejects.toMatchObject({ code: "vision_invalid_key", retryable: false });
  });

  test("treats an unparseable provider response as retryable", async () => {
    await expect(classifyProductMediaWithVision(collectedProduct(), config, {
      now: () => NOW,
      fetchImpl: fetchReturning({ choices: [{ message: { content: "抱歉无法理解" } }] }),
      encodeImage: encodeStub,
    })).rejects.toMatchObject({ code: "vision_unparseable", retryable: true });
  });

  test("degrades to the fallback model when the primary is rate limited", async () => {
    const calls: Array<{ model: string }> = [];
    let requestCount = 0;
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      calls.push({ model: body.model });
      requestCount += 1;
      if (requestCount === 1) {
        return new Response(JSON.stringify({ error: { code: "1305" } }), { status: 429 });
      }
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({ items: [{ candidate: "c1", eligible: true, color: "red" }] }),
          },
        }],
      }), { status: 200 });
    };
    const result = await classifyProductMediaWithVision(collectedProduct(), {
      ...config,
      fallbackModels: ["glm-4.1v-thinking-flash"],
    }, { now: () => NOW, fetchImpl, encodeImage: encodeStub });
    expect(calls.map((call) => call.model)).toEqual(["glm-4.6v-flash", "glm-4.1v-thinking-flash"]);
    expect(result.classification.model).toBe("glm-4.1v-thinking-flash");
    expect(result.assignments.get("red-main")).toBe("red");
  });

  test("pending classification and required check", () => {
    expect(pendingVisionClassification(NOW, config)).toMatchObject({
      version: 0,
      status: "pending",
      method: "vision",
      provider: config.provider,
      model: config.model,
      configurationId: visionClassifierConfigurationId(config),
    });
    expect(visionClassificationRequired(undefined, config)).toBe(true);
    expect(visionClassificationRequired({
      version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION - 1,
      status: "ready",
      completedAt: NOW.toISOString(),
    }, config)).toBe(true);
    expect(visionClassificationRequired({
      version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
      status: "ready",
      completedAt: NOW.toISOString(),
      configurationId: visionClassifierConfigurationId(config),
    }, config)).toBe(false);
    expect(visionClassificationRequired({
      version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
      status: "unsupported",
      completedAt: NOW.toISOString(),
      reason: "color_axis_missing",
      configurationId: visionClassifierConfigurationId(config),
    }, config)).toBe(false);
    expect(visionClassificationRequired({
      version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
      status: "pending",
      completedAt: NOW.toISOString(),
    }, config)).toBe(true);
    expect(visionClassificationRequired(undefined, undefined)).toBe(false);
  });

  test("requires one new classification when the configured provider or model changes", () => {
    const current = {
      version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
      status: "ready" as const,
      completedAt: NOW.toISOString(),
      configurationId: visionClassifierConfigurationId(config),
    };
    expect(visionClassificationRequired(current, config)).toBe(false);
    expect(visionClassificationRequired(current, {
      ...config,
      provider: "modelscope",
      baseUrl: "https://api-inference.modelscope.cn/v1",
      model: "Qwen/Qwen3-VL-8B-Instruct",
      fallbackModels: [],
    })).toBe(true);
  });

  test("reads generic OpenAI-compatible settings before legacy Zhipu settings", () => {
    expect(readVisionClassifierConfig({
      VISION_PROVIDER: "modelscope",
      VISION_API_KEY: "generic-key",
      VISION_BASE_URL: "https://api-inference.modelscope.cn/v1",
      VISION_MODEL: "Qwen/Qwen3-VL-8B-Instruct",
      VISION_FALLBACK_MODELS: "Qwen/Qwen3-VL-8B-Thinking",
      ZHIPU_API_KEY: "legacy-key",
    })).toMatchObject({
      provider: "modelscope",
      apiKey: "generic-key",
      baseUrl: "https://api-inference.modelscope.cn/v1",
      model: "Qwen/Qwen3-VL-8B-Instruct",
      fallbackModels: ["Qwen/Qwen3-VL-8B-Thinking"],
    });
    expect(readVisionClassifierConfig({ ZHIPU_API_KEY: "legacy-key" })).toMatchObject({
      provider: "zhipu",
      model: "glm-4.6v-flash",
    });
  });

  test("surfaces a typed error instead of throwing the raw failure", async () => {
    let error: unknown;
    try {
      await classifyProductMediaWithVision(collectedProduct(), config, {
        now: () => NOW,
        fetchImpl: fetchReturning({}, 500),
        encodeImage: encodeStub,
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(VisionClassifierError);
    expect((error as VisionClassifierError).retryable).toBe(true);
  });
});
