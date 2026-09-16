import {
  readDraftCopyAiConfig,
  type DraftCopyAiConfig,
} from "./draft-copy-ai-config.js";

/** 标题上限按 Unicode code point 计数；提示词、解析、保存和发布就绪四层共用这一份。 */
export const maxDraftCopyTitleLength = 150;
export const draftCopyPromptVersion = "draft-copy-v1";

export function draftCopyTitleLength(value: string): number {
  return [...value].length;
}

/** 生成用的文本证据：只包含可以追溯的来源事实，不带店铺凭据、Cookie 或图片。 */
export interface DraftCopyEvidence {
  platform: string;
  sourceTitle: string;
  sourceCategoryName?: string;
  sourceCategoryPath?: string[];
  standardCategoryId?: string | null;
  sourceParameters: Array<{ name: string; value: string }>;
  variantValues: string[];
}

export interface DraftCopyResult {
  title: string;
  description: string;
  provider: string;
  model: string;
  promptVersion: string;
}

export interface DraftCopyAiBoundary {
  generateCopy(evidence: DraftCopyEvidence): Promise<DraftCopyResult>;
}

export class DraftCopyAiError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly code: string,
  ) {
    super(message);
    this.name = "DraftCopyAiError";
  }
}

/**
 * 统一的文案 AI 边界：超时、HTTP 错误分类、严格 JSON 解析和输出校验都在这里，
 * 认领与草稿业务不直接解析供应商响应。
 */
export function createDraftCopyAi(
  config: DraftCopyAiConfig | undefined = readDraftCopyAiConfig(),
  fetchImpl: typeof fetch = fetch,
): DraftCopyAiBoundary | undefined {
  if (!config) return undefined;
  return {
    async generateCopy(evidence) {
      const models = [config.model, ...config.fallbackModels];
      let lastError: DraftCopyAiError | undefined;
      for (const model of models) {
        try {
          const payload = await postChatCompletion(config, fetchImpl, {
            model,
            temperature: 0,
            messages: [{ role: "user", content: draftCopyPrompt(evidence) }],
          });
          const copy = parseDraftCopy(payload);
          return { ...copy, provider: config.provider, model, promptVersion: draftCopyPromptVersion };
        } catch (error) {
          if (!(error instanceof DraftCopyAiError)) throw error;
          lastError = error;
          // 鉴权或配额类失败换模型也没用，直接失败让运营人员看到原因。
          if (!error.retryable) throw error;
        }
      }
      throw lastError ?? new DraftCopyAiError("The draft copy provider returned nothing.", true, "empty_response");
    },
  };
}

export function draftCopyPrompt(evidence: DraftCopyEvidence): string {
  return [
    "你是 SHEIN US 女鞋/女装的英文商品文案助手。只使用下面给出的来源证据写文案。",
    `目标平台：${evidence.platform}`,
    `来源标题：${evidence.sourceTitle || "（缺失）"}`,
    `来源类目：${evidence.sourceCategoryPath?.join(" > ") || evidence.sourceCategoryName || "（缺失）"}`,
    `内部标准类目：${evidence.standardCategoryId ?? "（未识别）"}`,
    ...(evidence.sourceParameters.length
      ? [`来源参数：${evidence.sourceParameters.map((item) => `${item.name}=${item.value}`).join("；")}`]
      : []),
    ...(evidence.variantValues.length ? [`规格取值：${evidence.variantValues.join("、")}`] : []),
    "",
    "标题要求：",
    `1. 去掉首尾空白后不超过 ${maxDraftCopyTitleLength} 个字符。`,
    "2. 先用英文点明商品类型，再放证据支持的核心属性、使用场景和购买意图长尾词组。",
    "3. 自然可读，不要重复同一个词，不要堆砌关键词。",
    "4. 不要带来源品牌，不要写“畅销”“第一”“认证”“原装”这类没有证据的声明。",
    "",
    "描述要求：",
    "1. 英文纯文本，覆盖商品类型、主要设计、适用场景和可以确认的规格。",
    "2. 只能重组来源证据里的可追溯事实，加上不带承诺性质的通用营销措辞。",
    "3. 不得虚构材质、品牌、产地、认证、条码、安全性或任何性能。",
    "",
    "严格只输出 JSON，不要输出其他文字：",
    '{"title":"<英文标题>","description":"<英文描述>"}',
  ].join("\n");
}

function parseDraftCopy(payload: unknown): { title: string; description: string } {
  const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> })
    ?.choices?.[0]?.message?.content;
  const text = typeof content === "string" ? content : "";
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) throw new DraftCopyAiError("The draft copy response was not JSON.", true, "invalid_json");
  let parsed: { title?: unknown; description?: unknown };
  try {
    parsed = JSON.parse(json) as { title?: unknown; description?: unknown };
  } catch {
    throw new DraftCopyAiError("The draft copy response could not be parsed.", true, "invalid_json");
  }
  if (typeof parsed.title !== "string" || typeof parsed.description !== "string") {
    throw new DraftCopyAiError(
      "The draft copy response is missing a title or a description.",
      true,
      "invalid_content",
    );
  }
  const title = parsed.title.trim();
  const description = parsed.description.trim();
  if (!title) throw new DraftCopyAiError("The generated title was empty.", true, "empty_title");
  if (!description) {
    throw new DraftCopyAiError("The generated description was empty.", true, "empty_description");
  }
  // 超长视为不合格并重试，绝不静默截断。
  if (draftCopyTitleLength(title) > maxDraftCopyTitleLength) {
    throw new DraftCopyAiError(
      `The generated title is longer than ${maxDraftCopyTitleLength} characters.`,
      true,
      "title_too_long",
    );
  }
  return { title, description };
}

async function postChatCompletion(
  config: DraftCopyAiConfig,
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
    clearTimeout(timer);
    throw new DraftCopyAiError(
      controller.signal.aborted
        ? "The draft copy provider timed out."
        : `The draft copy provider could not be reached: ${String(error)}`,
      true,
      controller.signal.aborted ? "timeout" : "unreachable",
    );
  }
  clearTimeout(timer);
  if (!response.ok) {
    // 401/403 是配置问题，重试和换模型都不会成功。
    const retryable = response.status !== 401 && response.status !== 403;
    throw new DraftCopyAiError(
      `The draft copy provider rejected the request with ${response.status}.`,
      retryable,
      retryable ? "provider_error" : "provider_unauthorized",
    );
  }
  try {
    return await response.json();
  } catch {
    throw new DraftCopyAiError("The draft copy response body could not be read.", true, "invalid_json");
  }
}
