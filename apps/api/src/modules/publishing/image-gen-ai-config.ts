export type ImageGenProvider = "openai-compatible" | "dashscope" | "gemini";

/**
 * AI 商品生图独立配置（IMAGE_GEN_AI_*）。
 * 未配置 API Key 或缺失必需 Base URL 时返回 undefined，不影响认领与既有图片流程。
 */
export interface ImageGenAiConfig {
  provider: ImageGenProvider;
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  maxAttempts: number;
  concurrency: number;
}

const defaultModels: Record<ImageGenProvider, string> = {
  "openai-compatible": "gpt-image-1",
  dashscope: "wanx2.1-imageedit",
  gemini: "gemini-2.5-flash-image-preview",
};

const defaultBaseUrls: Partial<Record<ImageGenProvider, string>> = {
  dashscope: "https://dashscope.aliyuncs.com/api/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
};

export function readImageGenAiConfig(
  env: NodeJS.ProcessEnv = process.env,
): ImageGenAiConfig | undefined {
  const apiKey = env.IMAGE_GEN_AI_API_KEY?.trim();
  if (!apiKey) return undefined;
  const rawProvider = env.IMAGE_GEN_AI_PROVIDER?.trim().toLowerCase();
  const provider: ImageGenProvider = rawProvider === "dashscope" || rawProvider === "gemini"
    ? rawProvider
    : "openai-compatible";
  const baseUrl = env.IMAGE_GEN_AI_BASE_URL?.trim() || defaultBaseUrls[provider];
  if (!baseUrl) return undefined;
  return {
    provider,
    apiKey,
    baseUrl,
    model: env.IMAGE_GEN_AI_MODEL?.trim() || defaultModels[provider],
    timeoutMs: parsePositiveNumber(env.IMAGE_GEN_AI_TIMEOUT_MS) ?? 90_000,
    maxAttempts: parsePositiveNumber(env.IMAGE_GEN_AI_MAX_ATTEMPTS) ?? 3,
    concurrency: parsePositiveNumber(env.IMAGE_GEN_AI_CONCURRENCY) ?? 2,
  };
}

function parsePositiveNumber(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : undefined;
}
