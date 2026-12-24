import {
  readVisionClassifierConfig,
  type VisionClassifierConfig,
} from "./vision-classifier-config.js";

export type PlatformDraftAiConfig = VisionClassifierConfig;

const defaultProvider = "modelscope";
const defaultBaseUrl = "https://api-inference.modelscope.cn/v1";
const defaultModel = "Qwen/Qwen3-VL-8B-Instruct";

/**
 * 读取类目识别和属性候选使用的 OpenAI-compatible 配置。
 * `CATEGORY_AI_*` 优先，未设置的项回退到对应的 `VISION_*`，最后才用默认值；
 * 完全没有密钥时返回 undefined，草稿继续使用规则识别和人工填写。
 */
export function readPlatformDraftAiConfig(
  env: NodeJS.ProcessEnv = process.env,
): PlatformDraftAiConfig | undefined {
  const vision = readVisionClassifierConfig(env);
  const apiKey = env.CATEGORY_AI_API_KEY?.trim() || vision?.apiKey;
  if (!apiKey) return undefined;
  const fallbackModels = parseModels(env.CATEGORY_AI_FALLBACK_MODELS) ?? vision?.fallbackModels;
  return {
    provider: env.CATEGORY_AI_PROVIDER?.trim() || vision?.provider || defaultProvider,
    apiKey,
    baseUrl: env.CATEGORY_AI_BASE_URL?.trim() || vision?.baseUrl || defaultBaseUrl,
    model: env.CATEGORY_AI_MODEL?.trim() || vision?.model || defaultModel,
    ...(fallbackModels ? { fallbackModels } : {}),
    timeoutMs: parsePositiveNumber(env.CATEGORY_AI_TIMEOUT_MS) ?? vision?.timeoutMs ?? 60_000,
    maxAttempts: parsePositiveNumber(env.CATEGORY_AI_MAX_ATTEMPTS) ?? vision?.maxAttempts ?? 3,
  };
}

function parseModels(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const models = value.split(",").map((model) => model.trim()).filter(Boolean);
  return models.length ? models : undefined;
}

function parsePositiveNumber(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}
