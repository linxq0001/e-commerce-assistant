import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createImageGenAi, imageGenPrompt } from "../src/image-gen-ai.js";
import { readImageGenAiConfig } from "../src/image-gen-ai-config.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function samplePngPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "image-gen-ai-"));
  tempDirs.push(dir);
  const path = join(dir, "source.png");
  const bytes = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#cc8844" } })
    .png()
    .toBuffer();
  await writeFile(path, bytes);
  return path;
}

describe("image generation AI boundary", () => {
  test("reads IMAGE_GEN_AI_* env config and requires api key and baseUrl for openai-compatible", () => {
    expect(readImageGenAiConfig({})).toBeUndefined();
    expect(readImageGenAiConfig({ IMAGE_GEN_AI_API_KEY: "key" })).toBeUndefined();
    expect(readImageGenAiConfig({
      IMAGE_GEN_AI_API_KEY: "key",
      IMAGE_GEN_AI_BASE_URL: "https://img.example/v1",
    })).toMatchObject({
      provider: "openai-compatible",
      model: "gpt-image-1",
      baseUrl: "https://img.example/v1",
      maxAttempts: 3,
      concurrency: 2,
    });
    expect(readImageGenAiConfig({
      IMAGE_GEN_AI_PROVIDER: "gemini",
      IMAGE_GEN_AI_API_KEY: "gem-key",
    })).toMatchObject({
      provider: "gemini",
      model: "gemini-2.5-flash-image-preview",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    });
  });

  test("builds distinct prompts for studio_cleanup and model_wear templates", () => {
    const cleanup = imageGenPrompt({
      sourceImagePath: "/tmp/a.png",
      template: "studio_cleanup",
      categoryScope: "women_shoes",
      colorLabel: "Black",
    });
    expect(cleanup).toContain("women's footwear product");
    expect(cleanup).toContain("Chinese text");
    expect(cleanup).toContain("studio background");

    const modelWear = imageGenPrompt({
      sourceImagePath: "/tmp/a.png",
      template: "model_wear",
      categoryScope: "women_apparel",
      colorLabel: "Ivory",
    });
    expect(modelWear).toContain("women's apparel garment");
    expect(modelWear).toContain("Western fashion model");
  });

  test("calls openai-compatible /images/edits and decodes base64 PNG output", async () => {
    const sourcePath = await samplePngPath();
    const outBytes = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ffffff" } })
      .png()
      .toBuffer();
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      data: [{ b64_json: outBytes.toString("base64") }],
    }), { status: 200, headers: { "content-type": "application/json" } }));

    const ai = createImageGenAi({
      provider: "openai-compatible",
      apiKey: "img-key",
      baseUrl: "https://img.example/v1",
      model: "gpt-image-1",
      timeoutMs: 10_000,
      maxAttempts: 3,
      concurrency: 2,
    }, fetchImpl)!;

    const result = await ai.generateImage({
      sourceImagePath: sourcePath,
      template: "studio_cleanup",
      categoryScope: "women_shoes",
    });
    expect(result.provider).toBe("openai-compatible");
    expect(result.model).toBe("gpt-image-1");
    expect(result.bytes.byteLength).toBeGreaterThan(0);
    const [url, init] = fetchImpl.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://img.example/v1/images/edits");
    expect(init.headers).toMatchObject({ authorization: "Bearer img-key" });
  });

  test("calls gemini generateContent endpoint and extracts inlineData image", async () => {
    const sourcePath = await samplePngPath();
    const outBytes = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#112233" } })
      .jpeg()
      .toBuffer();
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{ inlineData: { mimeType: "image/jpeg", data: outBytes.toString("base64") } }],
        },
      }],
    }), { status: 200, headers: { "content-type": "application/json" } }));

    const ai = createImageGenAi({
      provider: "gemini",
      apiKey: "gem-key",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash-image-preview",
      timeoutMs: 10_000,
      maxAttempts: 3,
      concurrency: 2,
    }, fetchImpl)!;

    const result = await ai.generateImage({
      sourceImagePath: sourcePath,
      template: "model_wear",
      categoryScope: "women_shoes",
    });
    expect(result.mimeType).toBe("image/jpeg");
    expect(result.bytes.byteLength).toBe(outBytes.byteLength);
  });
});
