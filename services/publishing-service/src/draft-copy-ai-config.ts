/**
 * 发布草稿自动文案的独立配置族。它必须和视觉分类、类目识别分开：
 * 这三件事用不同供应商和不同账单，共用一套密钥只会让其中一处没法单独关闭。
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
 * 只读环境变量，不在代码里写真实凭据，也不给 base URL 猜默认值：
 * 缺 apiKey 或 baseUrl 就返回 undefined，草稿继续可用人工编辑。
 */
export function readDraftCopyAiConfig(
  env: NodeJS.ProcessEnv = process.env,
): DraftCopyAiConfig | undefined {
  const apiKey = env.DRAFT_COPY_AI_API_KEY?.trim();
  const baseUrl = env.DRAFT_COPY_AI_BASE_URL?.trim();
  if (!apiKey || !baseUrl) return undefined;
  return {
    provider: env.DRAFT_COPY_AI_PROVIDER?.trim() || defaultDraftCopyProvider,
    apiKey,
    baseUrl,
    model: env.DRAFT_COPY_AI_MODEL?.trim() || defaultDraftCopyModel,
    fallbackModels: parseModels(env.DRAFT_COPY_AI_FALLBACK_MODELS),
    timeoutMs: parsePositiveNumber(env.DRAFT_COPY_AI_TIMEOUT_MS) ?? 60_000,
    maxAttempts: parsePositiveNumber(env.DRAFT_COPY_AI_MAX_ATTEMPTS) ?? 3,
    concurrency: parsePositiveNumber(env.DRAFT_COPY_AI_CONCURRENCY) ?? 2,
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
