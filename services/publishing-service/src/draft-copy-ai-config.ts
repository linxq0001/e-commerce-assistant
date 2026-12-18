import { readPlatformDraftAiConfig } from "./platform-draft-ai-config.js";

/**
 * 发布草稿自动文案的独立配置族。优先读取 DRAFT_COPY_AI_*；
 * 未单独配置时回退到类目/视觉 AI 的 OpenAI-compatible 凭据（如 CATEGORY_AI_*、VISION_*、ZHIPU_API_KEY），
 * 让已有模型凭据的部署无需重复填密钥就能启用英文标题与描述生成。
 */
export interface DraftCopyAiConfig {
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  fallbackModels: string[];
  timeoutMs: number;
  maxAttempts: number;
  concurrency: number;
}

export const defaultDraftCopyProvider = "commandcode";
export const defaultDraftCopyModel = "commandcode/deepseek-v4.1-flash";

/**
 * 只读环境变量，不在代码里写真实凭据：
 * 显式设置 DRAFT_COPY_AI_API_KEY 时必须同时设置 DRAFT_COPY_AI_BASE_URL；
 * 完全未设置 DRAFT_COPY_AI_API_KEY 时尝试复用通用 AI 凭据，都不存在则返回 undefined。
 */
export function readDraftCopyAiConfig(
  env: NodeJS.ProcessEnv = process.env,
): DraftCopyAiConfig | undefined {
  const apiKey = env.DRAFT_COPY_AI_API_KEY?.trim();
  const baseUrl = env.DRAFT_COPY_AI_BASE_URL?.trim();
  if (apiKey) {
    if (!baseUrl) return undefined;
    return {
      provider: env.DRAFT_COPY_AI_PROVIDER?.trim() || defaultDraftCopyProvider,
      apiKey,
      baseUrl,
      model: env.DRAFT_COPY_AI_MODEL?.trim() || defaultDraftCopyModel,
      fallbackModels: parseModels(env.DRAFT_COPY_AI_FALLBACK_MODELS),
      timeoutMs: parsePositiveNumber(env.DRAFT_COPY_AI_TIMEOUT_MS) ?? 60_000,
      maxAttempts: parsePositiveNumber(env.DRAFT_COPY_AI_MAX_ATTEMPTS) ?? 3,
      concurrency: parsePositiveNumber(env.DRAFT_COPY_AI_CONCURRENCY) ?? 3,
    };
  }
  const fallback = readPlatformDraftAiConfig(env);
  if (!fallback) return undefined;
  return {
    provider: env.DRAFT_COPY_AI_PROVIDER?.trim() || fallback.provider,
    apiKey: fallback.apiKey,
    baseUrl: baseUrl || fallback.baseUrl,
    model: env.DRAFT_COPY_AI_MODEL?.trim() || fallback.model,
    fallbackModels: env.DRAFT_COPY_AI_FALLBACK_MODELS?.trim()
      ? parseModels(env.DRAFT_COPY_AI_FALLBACK_MODELS)
      : (fallback.fallbackModels ?? []),
    timeoutMs: parsePositiveNumber(env.DRAFT_COPY_AI_TIMEOUT_MS) ?? fallback.timeoutMs,
    maxAttempts: parsePositiveNumber(env.DRAFT_COPY_AI_MAX_ATTEMPTS) ?? fallback.maxAttempts,
    concurrency: parsePositiveNumber(env.DRAFT_COPY_AI_CONCURRENCY) ?? 3,
  };
}

function parseModels(value: string | undefined): string[] {
  if (!value?.trim()) return [];
  return value.split(",").map((model) => model.trim()).filter(Boolean);
}

function parsePositiveNumber(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : undefined;
}
