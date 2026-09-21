import {
  readPlatformDraftAiConfig,
  type PlatformDraftAiConfig,
} from "./platform-draft-ai-config.js";
import type {
  CategoryResolutionAiBoundary,
  CategoryCandidate,
  CategoryResolutionEvidence,
} from "./platform-category-resolver.js";

export interface AiFieldChoice {
  fieldId: string;
  optionId: string;
  confidence?: number;
  reason?: string;
}

export interface AiFieldChoiceInput {
  evidence: CategoryResolutionEvidence;
  fields: Array<{
    id: string;
    label: string;
    labelEn?: string;
    control: string;
    options: Array<{ optionId: string; label: string }>;
  }>;
}

export interface PlatformDraftAiBoundary extends CategoryResolutionAiBoundary {
  chooseFieldValues(input: AiFieldChoiceInput): Promise<AiFieldChoice[]>;
}

/**
 * 类目候选排序和属性候选选择使用 OpenAI 兼容的 chat completions 端点，配置沿用
 * 云端视觉分类的 VISION_* 变量，避免再引入一套凭据；没有配置时不注册该能力。
 */
export function createPlatformDraftAi(
  config: PlatformDraftAiConfig | undefined = readPlatformDraftAiConfig(),
  fetchImpl: typeof fetch = fetch,
): PlatformDraftAiBoundary | undefined {
  if (!config) return undefined;
  const complete = async (model: string, prompt: string) => {
    const payload = await postChatCompletion(config, fetchImpl, {
      model,
      temperature: 0,
      messages: [{ role: "user", content: prompt }],
    });
    return payload;
  };
  return {
    async rankCategories({ evidence, candidates }) {
      const models = [config.model, ...(config.fallbackModels ?? [])];
      let lastError: unknown;
      for (const model of models) {
        try {
          const payload = await complete(model, promptText(evidence, candidates));
          return parseRanking(payload, candidates);
        } catch (error) {
          if (error instanceof CategoryAiError && error.retryable) {
            lastError = error;
            continue;
          }
          throw error;
        }
      }
      throw lastError;
    },
    async chooseFieldValues({ evidence, fields }) {
      if (!fields.length) return [];
      const models = [config.model, ...(config.fallbackModels ?? [])];
      let lastError: unknown;
      for (const model of models) {
        try {
          const payload = await complete(model, fieldPromptText(evidence, fields));
          return parseFieldChoices(payload, fields);
        } catch (error) {
          if (error instanceof CategoryAiError && error.retryable) {
            lastError = error;
            continue;
          }
          throw error;
        }
      }
      throw lastError;
    },
  };
}

export class CategoryAiError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = "CategoryAiError";
    this.retryable = retryable;
  }
}

function promptText(evidence: CategoryResolutionEvidence, candidates: CategoryCandidate[]): string {
  const lines = [
    "你是 SHEIN 女鞋发布助手。请根据来源商品的证据，在给定的 SHEIN 末级类目候选中排序。",
    `商品标题：${evidence.title || "（缺失）"}`,
    `来源类目：${evidence.sourceCategoryPath?.join(" > ") || evidence.sourceCategoryName || "（缺失）"}`,
    `内部标准类目：${evidence.standardCategoryId ?? "（未识别）"}`,
    ...(evidence.sourceAttributeNames?.length
      ? [`来源参数：${evidence.sourceAttributeNames.join("、")}`]
      : []),
    "候选末级类目：",
    ...candidates.map((candidate) =>
      `- ${candidate.categoryId} | ${candidate.path.join(" > ")}`),
    "只使用上面给出的证据判断，不要引入外部知识或猜测商品材质、品牌、认证。",
    "如果证据不足以区分类目，把该项 confidence 设为 0 并说明原因。",
    "严格只输出 JSON，不要输出其他文字：",
    '{"items":[{"categoryId":"<候选 ID>","confidence":0到1之间的小数,"reason":"判断依据"},...]}',
    "items 必须覆盖全部候选，并按 confidence 从高到低排序。",
  ];
  return lines.join("\n");
}

function fieldPromptText(evidence: CategoryResolutionEvidence, fields: AiFieldChoiceInput["fields"]): string {
  const lines = [
    "你是 SHEIN 女鞋发布助手。请根据来源商品证据，为下面每个 SHEIN 属性从平台枚举中选择最合适的一项。",
    `商品标题：${evidence.title || "（缺失）"}`,
    `来源类目：${evidence.sourceCategoryPath?.join(" > ") || evidence.sourceCategoryName || "（缺失）"}`,
    `内部标准类目：${evidence.standardCategoryId ?? "（未识别）"}`,
    ...(evidence.sourceAttributeNames?.length
      ? [`来源参数名称：${evidence.sourceAttributeNames.join("、")}`]
      : []),
    ...(evidence.sourceAttributeValues?.length
      ? [`来源参数取值：${evidence.sourceAttributeValues.join("；")}`]
      : []),
    "待选属性：",
    ...fields.map((field) =>
      `- ${field.id} | ${field.label}${field.labelEn ? ` / ${field.labelEn}` : ""} | 枚举：${
        field.options.map((option) => `${option.optionId}=${option.label}`).join("; ")}`),
    "硬性规则：",
    "1. 只能使用上面列出的枚举 ID，不要编造新的选项或数值。",
    "2. 材质、认证、产地、条码、品牌等事实性属性只有在来源证据中出现相同或等价信息时才能选择，否则不要输出该字段。",
    "3. 无法可靠判断的字段直接省略，不要用默认值凑数。",
    "严格只输出 JSON，不要输出其他文字：",
    '{"items":[{"fieldId":"<字段 ID>","optionId":"<枚举 ID>","confidence":0到1之间的小数,"reason":"依据"},...]}',
  ];
  return lines.join("\n");
}

function parseFieldChoices(
  payload: unknown,
  fields: AiFieldChoiceInput["fields"],
): AiFieldChoice[] {
  const items = jsonItems(payload);
  const byField = new Map(fields.map((field) => [field.id, field]));
  return items.flatMap((entry) => {
    const item = entry as { fieldId?: unknown; optionId?: unknown; confidence?: unknown; reason?: unknown };
    if (typeof item.fieldId !== "string" || typeof item.optionId !== "string") return [];
    const field = byField.get(item.fieldId);
    if (!field || !field.options.some((option) => option.optionId === item.optionId)) return [];
    const confidence = typeof item.confidence === "number" && Number.isFinite(item.confidence)
      ? item.confidence
      : undefined;
    return [{
      fieldId: item.fieldId,
      optionId: item.optionId,
      ...(confidence !== undefined ? { confidence } : {}),
      ...(typeof item.reason === "string" && item.reason.trim() ? { reason: item.reason.trim() } : {}),
    }];
  });
}

function jsonItems(payload: unknown): unknown[] {
  const content = (payload as {
    choices?: Array<{ message?: { content?: unknown } }>;
  })?.choices?.[0]?.message?.content;
  const text = typeof content === "string" ? content : "";
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) throw new CategoryAiError("The draft AI response was not JSON.", true);
  let parsed: { items?: unknown };
  try {
    parsed = JSON.parse(json) as { items?: unknown };
  } catch {
    throw new CategoryAiError("The draft AI response could not be parsed.", true);
  }
  return Array.isArray(parsed.items) ? parsed.items : [];
}

async function postChatCompletion(
  config: PlatformDraftAiConfig,
  fetchImpl: typeof fetch,
  body: unknown,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    throw new CategoryAiError(
      controller.signal.aborted
        ? "The category AI provider timed out."
        : `The category AI provider could not be reached: ${String(error)}`,
      true,
    );
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    throw new CategoryAiError(
      `The category AI provider rejected the request with ${response.status}.`,
      response.status >= 429,
    );
  }
  return await response.json();
}

function parseRanking(
  payload: unknown,
  candidates: CategoryCandidate[],
): Array<{ categoryId: string; confidence?: number; reason?: string }> {
  const known = new Set(candidates.map((candidate) => candidate.categoryId));
  return jsonItems(payload).flatMap((entry) => {
    const item = entry as { categoryId?: unknown; confidence?: unknown; reason?: unknown };
    if (typeof item.categoryId !== "string" || !known.has(item.categoryId)) return [];
    const confidence = typeof item.confidence === "number" && Number.isFinite(item.confidence)
      ? item.confidence
      : undefined;
    return [{
      categoryId: item.categoryId,
      ...(confidence !== undefined ? { confidence } : {}),
      ...(typeof item.reason === "string" && item.reason.trim() ? { reason: item.reason.trim() } : {}),
    }];
  }).sort((left, right) => (right.confidence ?? 0) - (left.confidence ?? 0));
}
