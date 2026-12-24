import { createHash } from "node:crypto";

export interface VisionClassifierConfig {
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  /** 免费档过载（429/服务端错误）时依次尝试的降级模型，可空。 */
  fallbackModels?: string[];
  timeoutMs: number;
  maxAttempts: number;
}

/**
 * 读取 OpenAI-compatible 视觉分类配置。通用 VISION_* 配置优先，
 * 旧 ZHIPU_* 变量仅作兼容输入。未配置密钥时返回 undefined，继续离线分类。
 */
export function readVisionClassifierConfig(
  env: NodeJS.ProcessEnv = process.env,
): VisionClassifierConfig | undefined {
  const apiKey = env.VISION_API_KEY?.trim();
  if (apiKey) {
    return {
      provider: env.VISION_PROVIDER?.trim() || "modelscope",
      apiKey,
      baseUrl: env.VISION_BASE_URL?.trim() || "https://api-inference.modelscope.cn/v1",
      model: env.VISION_MODEL?.trim() || "Qwen/Qwen3-VL-8B-Instruct",
      fallbackModels: parseModels(env.VISION_FALLBACK_MODELS),
      timeoutMs: 60_000,
      maxAttempts: 5,
    };
  }

  const legacyApiKey = env.ZHIPU_API_KEY?.trim();
  if (!legacyApiKey) return undefined;
  return {
    provider: "zhipu",
    apiKey: legacyApiKey,
    baseUrl: env.ZHIPU_VISION_BASE_URL?.trim() || "https://open.bigmodel.cn/api/paas/v4",
    model: env.ZHIPU_VISION_MODEL?.trim() || "glm-4.6v-flash",
    fallbackModels: parseModels(env.ZHIPU_VISION_FALLBACK_MODELS),
    timeoutMs: 60_000,
    maxAttempts: 5,
  };
}

export function visionClassifierConfigurationId(config: VisionClassifierConfig): string {
  return createHash("sha256")
    .update(JSON.stringify({
      provider: config.provider,
      baseUrl: config.baseUrl.replace(/\/$/, ""),
      model: config.model,
      fallbackModels: config.fallbackModels ?? [],
    }))
    .digest("hex")
    .slice(0, 16);
}

function parseModels(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean);
}
