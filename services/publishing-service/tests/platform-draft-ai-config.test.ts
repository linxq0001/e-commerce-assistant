import { describe, expect, test } from "vitest";
import { readPlatformDraftAiConfig } from "../src/platform-draft-ai-config.js";

describe("platform draft AI configuration", () => {
  test("uses CATEGORY_AI_* before VISION_* and falls back per field", () => {
    expect(readPlatformDraftAiConfig({
      VISION_API_KEY: "vision-key",
      VISION_BASE_URL: "https://vision.example/v1",
      VISION_MODEL: "vision-model",
      CATEGORY_AI_API_KEY: "category-key",
      CATEGORY_AI_MODEL: "cheap-text-model",
    })).toEqual({
      provider: "modelscope",
      apiKey: "category-key",
      baseUrl: "https://vision.example/v1",
      model: "cheap-text-model",
      fallbackModels: [],
      timeoutMs: 60_000,
      maxAttempts: 5,
    });
  });

  test("stays unavailable when neither provider is configured", () => {
    expect(readPlatformDraftAiConfig({})).toBeUndefined();
  });

  test("reuses the vision provider when only VISION_* is configured", () => {
    expect(readPlatformDraftAiConfig({ VISION_API_KEY: "vision-key" })).toMatchObject({
      apiKey: "vision-key",
      baseUrl: "https://api-inference.modelscope.cn/v1",
    });
  });

  test("accepts an explicit timeout and fallback model list", () => {
    expect(readPlatformDraftAiConfig({
      CATEGORY_AI_API_KEY: "category-key",
      CATEGORY_AI_BASE_URL: "https://text.example/v1",
      CATEGORY_AI_MODEL: "primary",
      CATEGORY_AI_FALLBACK_MODELS: "backup-a, backup-b",
      CATEGORY_AI_TIMEOUT_MS: "15000",
    })).toMatchObject({
      baseUrl: "https://text.example/v1",
      fallbackModels: ["backup-a", "backup-b"],
      timeoutMs: 15_000,
    });
  });
});
