import { readFileSync } from "node:fs";
import sharp from "sharp";
import {
  readImageGenAiConfig,
  type ImageGenAiConfig,
} from "./image-gen-ai-config.js";

export type ImageGenTemplate = "studio_cleanup" | "model_wear";
export type ImageGenCategoryScope = "women_shoes" | "women_apparel" | "women_brooches" | "general";

export const imageGenPromptVersion = "image-gen-v1";

export interface ImageGenRequest {
  sourceImagePath: string;
  template: ImageGenTemplate;
  categoryScope: ImageGenCategoryScope;
  colorLabel?: string;
  customPrompt?: string;
}

export interface ImageGenResult {
  bytes: Uint8Array;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  provider: string;
  model: string;
  promptVersion: string;
}

export interface ImageGenAiBoundary {
  generateImage(request: ImageGenRequest): Promise<ImageGenResult>;
}

export class ImageGenAiError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly code: string,
  ) {
    super(message);
    this.name = "ImageGenAiError";
  }
}

export function imageGenPrompt(request: ImageGenRequest): string {
  const categorySubject = request.categoryScope === "women_shoes"
    ? "women's footwear product"
    : request.categoryScope === "women_brooches"
      ? "women's fashion brooch pin"
      : request.categoryScope === "women_apparel"
        ? "women's apparel garment"
        : "fashion product";
  const colorHint = request.colorLabel ? ` Color specification: ${request.colorLabel}.` : "";
  const extra = request.customPrompt?.trim() ? ` Additional styling instruction: ${request.customPrompt.trim()}.` : "";
  if (request.template === "model_wear") {
    return [
      `Using the exact ${categorySubject} shown in the reference image, strictly preserve its silhouette, color, pattern, hardware, stitching, and structural details without changing the design.${colorHint}`,
      "Place the exact product naturally on a Western fashion model in a clean, bright lifestyle editorial setting (e.g., minimalist studio or sunlit urban street) with realistic proportions and lighting.",
      "Do not add any text, watermarks, brand logos, or promotional badges.",
    ].join(" ") + extra;
  }
  return [
    `Edit this ${categorySubject} photo while strictly preserving the exact product shape, color, texture, pattern, and hardware details.${colorHint}`,
    "Completely remove all Chinese text, promotional stickers, watermarks, price tags, borders, and cluttered backgrounds.",
    "Center the product cleanly on a bright, neutral minimalist e-commerce studio background with soft, natural studio lighting and subtle contact shadow.",
  ].join(" ") + extra;
}

export function createImageGenAi(
  config: ImageGenAiConfig | undefined = readImageGenAiConfig(),
  fetchImpl: typeof fetch = fetch,
): ImageGenAiBoundary | undefined {
  if (!config) return undefined;
  return {
    async generateImage(request) {
      if (config.provider === "gemini") {
        return await generateWithGemini(config, request, fetchImpl);
      }
      if (config.provider === "dashscope") {
        return await generateWithDashScope(config, request, fetchImpl);
      }
      return await generateWithOpenAiCompatible(config, request, fetchImpl);
    },
  };
}

async function generateWithOpenAiCompatible(
  config: ImageGenAiConfig,
  request: ImageGenRequest,
  fetchImpl: typeof fetch,
): Promise<ImageGenResult> {
  const pngBuffer = await encodeSourcePng(request.sourceImagePath);
  const form = new FormData();
  form.set("model", config.model);
  form.set("prompt", imageGenPrompt(request));
  form.set("n", "1");
  form.set("size", "1024x1024");
  form.set("response_format", "b64_json");
  form.set("image", new Blob([new Uint8Array(pngBuffer)], { type: "image/png" }), "source.png");

  const payload = await fetchJsonWithTimeout(
    `${config.baseUrl.replace(/\/$/, "")}/images/edits`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${config.apiKey}` },
      body: form,
    },
    config.timeoutMs,
    fetchImpl,
  );
  const first = (payload as { data?: Array<{ b64_json?: unknown; url?: unknown }> })?.data?.[0];
  if (typeof first?.b64_json === "string" && first.b64_json.trim()) {
    return {
      bytes: Uint8Array.from(Buffer.from(first.b64_json, "base64")),
      mimeType: "image/png",
      provider: config.provider,
      model: config.model,
      promptVersion: imageGenPromptVersion,
    };
  }
  if (typeof first?.url === "string" && first.url.trim()) {
    return await downloadGeneratedUrl(first.url, config, fetchImpl);
  }
  throw new ImageGenAiError("The image generation response contained no image payload.", true, "invalid_image_response");
}

async function generateWithGemini(
  config: ImageGenAiConfig,
  request: ImageGenRequest,
  fetchImpl: typeof fetch,
): Promise<ImageGenResult> {
  const pngBuffer = await encodeSourcePng(request.sourceImagePath);
  const endpoint = `${config.baseUrl.replace(/\/$/, "")}/models/${encodeURIComponent(config.model)}:generateContent`;
  const payload = await fetchJsonWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: {
        "x-goog-api-key": config.apiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: imageGenPrompt(request) },
            { inlineData: { mimeType: "image/png", data: pngBuffer.toString("base64") } },
          ],
        }],
      }),
    },
    config.timeoutMs,
    fetchImpl,
  );
  const parts = (payload as {
    candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: unknown; mimeType?: unknown } }> } }>;
  })?.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    const data = part.inlineData?.data;
    if (typeof data !== "string" || !data.trim()) continue;
    return {
      bytes: Uint8Array.from(Buffer.from(data, "base64")),
      mimeType: normalizeMimeType(part.inlineData?.mimeType),
      provider: config.provider,
      model: config.model,
      promptVersion: imageGenPromptVersion,
    };
  }
  throw new ImageGenAiError("The Gemini image response contained no image bytes.", true, "invalid_image_response");
}

async function generateWithDashScope(
  config: ImageGenAiConfig,
  request: ImageGenRequest,
  fetchImpl: typeof fetch,
): Promise<ImageGenResult> {
  const pngBuffer = await encodeSourcePng(request.sourceImagePath);
  const endpoint = `${config.baseUrl.replace(/\/$/, "")}/services/aigc/image2image/image-synthesis`;
  const payload = await fetchJsonWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        input: {
          function: "description_edit",
          prompt: imageGenPrompt(request),
          base_image_url: `data:image/png;base64,${pngBuffer.toString("base64")}`,
        },
        parameters: { n: 1 },
      }),
    },
    config.timeoutMs,
    fetchImpl,
  );
  const resultUrl = (payload as { output?: { results?: Array<{ url?: unknown }> } })?.output?.results?.[0]?.url;
  if (typeof resultUrl === "string" && resultUrl.trim()) {
    return await downloadGeneratedUrl(resultUrl, config, fetchImpl);
  }
  throw new ImageGenAiError("The DashScope response returned no output image URL.", true, "invalid_image_response");
}

async function downloadGeneratedUrl(
  url: string,
  config: ImageGenAiConfig,
  fetchImpl: typeof fetch,
): Promise<ImageGenResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) {
      throw new ImageGenAiError(
        `Downloading generated image failed with HTTP ${response.status}.`,
        response.status >= 500 || response.status === 429,
        "download_failed",
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.byteLength) {
      throw new ImageGenAiError("The downloaded generated image was empty.", true, "invalid_image_response");
    }
    return {
      bytes,
      mimeType: normalizeMimeType(response.headers.get("content-type")?.split(";")[0]),
      provider: config.provider,
      model: config.model,
      promptVersion: imageGenPromptVersion,
    };
  } catch (error) {
    if (error instanceof ImageGenAiError) throw error;
    throw new ImageGenAiError(
      controller.signal.aborted ? "Downloading generated image timed out." : `Image download failed: ${String(error)}`,
      true,
      controller.signal.aborted ? "timeout" : "unreachable",
    );
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (error) {
    clearTimeout(timer);
    throw new ImageGenAiError(
      controller.signal.aborted
        ? "The image generation provider timed out."
        : `The image generation provider could not be reached: ${String(error)}`,
      true,
      controller.signal.aborted ? "timeout" : "unreachable",
    );
  }
  clearTimeout(timer);
  if (!response.ok) {
    const retryable = response.status !== 401 && response.status !== 403 && response.status !== 400;
    throw new ImageGenAiError(
      `The image generation provider rejected the request with ${response.status}.`,
      retryable,
      response.status === 401 || response.status === 403 ? "provider_unauthorized" : "provider_error",
    );
  }
  try {
    return await response.json();
  } catch {
    throw new ImageGenAiError("The image generation response was not valid JSON.", true, "invalid_json");
  }
}

async function encodeSourcePng(path: string): Promise<Buffer> {
  try {
    const input = readFileSync(path);
    return await sharp(input)
      .rotate()
      .resize({ width: 1536, height: 1536, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch (error) {
    throw new ImageGenAiError(`Source image could not be prepared: ${String(error)}`, false, "source_image_unreadable");
  }
}

function normalizeMimeType(value: unknown): "image/png" | "image/jpeg" | "image/webp" {
  if (value === "image/jpeg" || value === "image/jpg") return "image/jpeg";
  if (value === "image/webp") return "image/webp";
  return "image/png";
}
