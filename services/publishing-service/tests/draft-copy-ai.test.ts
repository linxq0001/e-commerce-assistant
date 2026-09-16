import { describe, expect, test, vi } from "vitest";
import {
  createDraftCopyAi,
  draftCopyTitleLength,
  maxDraftCopyTitleLength,
  type DraftCopyEvidence,
} from "../src/draft-copy-ai.js";
import { readDraftCopyAiConfig } from "../src/draft-copy-ai-config.js";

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
    const fetchImpl = vi.fn(async () => content({ title: "Running Shoes", description: "A pair of shoes." }));
    const ai = createDraftCopyAi(config(), fetchImpl)!;

    const result = await ai.generateCopy(evidence);

    expect(result).toMatchObject({
      title: "Running Shoes",
      description: "A pair of shoes.",
      provider: "commandcode",
      model: "commandcode/deepseek-v4.1-flash",
      promptVersion: "draft-copy-v1",
    });
    const [url, init] = fetchImpl.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://copy.example/v1/chat/completions");
    expect(init.headers).toMatchObject({ authorization: "Bearer test-key" });
    const body = JSON.parse(String(init.body)) as {
      model: string;
      messages: Array<{ content: string }>;
    };
    expect(body.model).toBe("commandcode/deepseek-v4.1-flash");
    const prompt = body.messages[0]!.content;
    expect(prompt).toContain("Women loafers casual shoes");
    expect(prompt).toContain("女鞋 > 乐福鞋");
    expect(prompt).toContain("鞋面材质=PU");
    expect(prompt).toContain(String(maxDraftCopyTitleLength));
    expect(prompt).toContain("不要带来源品牌");
    // 只发文本证据，不发送凭据、Cookie 或图片。
    expect(prompt).not.toMatch(/cookie|authorization|bearer/i);
  });

  test("accepts exactly the title limit and refuses a longer title instead of truncating it", async () => {
    const longest = "a".repeat(maxDraftCopyTitleLength);
    const accepted = createDraftCopyAi(config(), vi.fn(async () => content({
      title: longest, description: "Description",
    })))!;
    expect(draftCopyTitleLength((await accepted.generateCopy(evidence)).title))
      .toBe(maxDraftCopyTitleLength);

    const tooLong = `${longest}a`;
    const rejected = createDraftCopyAi(config(), vi.fn(async () => content({
      title: tooLong, description: "Description",
    })))!;
    await expect(rejected.generateCopy(evidence)).rejects.toMatchObject({
      code: "title_too_long",
      retryable: true,
    });
  });

  test("refuses empty or malformed generations", async () => {
    const cases = [
      { payload: { title: "   ", description: "Description" }, code: "empty_title" },
      { payload: { title: "Title", description: "  " }, code: "empty_description" },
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
        .mockResolvedValueOnce(content({ title: "Fallback title", description: "Fallback description." })),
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

  test("stays disabled until a key and base URL are configured, and pins the model by default", () => {
    expect(readDraftCopyAiConfig({})).toBeUndefined();
    expect(readDraftCopyAiConfig({ DRAFT_COPY_AI_API_KEY: "key" })).toBeUndefined();
    expect(readDraftCopyAiConfig({
      DRAFT_COPY_AI_API_KEY: "key",
      DRAFT_COPY_AI_BASE_URL: "https://copy.example/v1",
    })).toMatchObject({
      provider: "commandcode",
      model: "commandcode/deepseek-v4.1-flash",
      maxAttempts: 3,
      concurrency: 2,
    });
  });
});
