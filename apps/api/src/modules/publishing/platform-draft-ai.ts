import sharp from "sharp";
import {
  readPlatformDraftAiConfig,
  type PlatformDraftAiConfig,
} from "./platform-draft-ai-config.js";
import {
  detectEvidenceScope,
  type CategoryResolutionAiBoundary,
  type CategoryCandidate,
  type CategoryResolutionEvidence,
} from "./platform-category-resolver.js";

const CATEGORY_VISION_MAX_DIMENSION = 768;
const FIELD_VISION_MAX_DIMENSION = 512;
const MAX_CATEGORY_IMAGES = 3;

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

export interface PlatformDraftAiDependencies {
  encodeImage?: (path: string, maxDimension: number) => Promise<string>;
}

type ChatMessageContent =
  | string
  | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;

/**
 * 类目候选排序和属性候选选择使用 OpenAI 兼容的 chat completions 端点，配置沿用
 * 云端视觉分类的 VISION_* 变量，避免再引入一套凭据；没有配置时不注册该能力。
 */
export function createPlatformDraftAi(
  config: PlatformDraftAiConfig | undefined = readPlatformDraftAiConfig(),
  fetchImpl: typeof fetch = fetch,
  deps: PlatformDraftAiDependencies = {},
): PlatformDraftAiBoundary | undefined {
  if (!config) return undefined;
  const encodeImage = deps.encodeImage ?? defaultEncodeImage;
  let visionUnsupported = false;
  const complete = async (model: string, content: ChatMessageContent) => {
    const body: Record<string, unknown> = {
      model,
      temperature: 0,
      messages: [{ role: "user", content }],
    };
    if (shouldDisableZhipuThinking(config, model)) {
      body.thinking = { type: "disabled" };
    }
    return postChatCompletion(config, fetchImpl, body);
  };
  const completeWithTextFallback = async (
    model: string,
    multimodalContent: ChatMessageContent,
    textOnlyContent: string,
  ) => {
    if (visionUnsupported || typeof multimodalContent === "string") {
      return complete(model, textOnlyContent);
    }
    try {
      return await complete(model, multimodalContent);
    } catch (error) {
      // 纯文本模型（如 deepseek-chat/deepseek-flash）不支持 image_url 会返回 400/422，自动降级为纯文本重试。
      if (error instanceof CategoryAiError && (error.status === 400 || error.status === 422)) {
        visionUnsupported = true;
        return complete(model, textOnlyContent);
      }
      throw error;
    }
  };
  return {
    async rankCategories({ evidence, candidates }) {
      const textOnly = promptText(evidence, candidates, false);
      const content = visionUnsupported
        ? textOnly
        : await buildCategoryMessageContent(evidence, candidates, encodeImage);
      const models = [config.model, ...(config.fallbackModels ?? [])];
      let lastError: unknown;
      for (const model of models) {
        try {
          const payload = await completeWithTextFallback(model, content, textOnly);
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
      const textOnly = fieldPromptText(evidence, fields, false);
      const content = visionUnsupported
        ? textOnly
        : await buildFieldMessageContent(evidence, fields, encodeImage);
      const models = [config.model, ...(config.fallbackModels ?? [])];
      let lastError: unknown;
      for (const model of models) {
        try {
          const payload = await completeWithTextFallback(model, content, textOnly);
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
  readonly status: number | undefined;
  constructor(message: string, retryable: boolean, status?: number) {
    super(message);
    this.name = "CategoryAiError";
    this.retryable = retryable;
    this.status = status;
  }
}

function shouldDisableZhipuThinking(config: PlatformDraftAiConfig, model: string): boolean {
  return (config.provider === "zhipu" || /bigmodel\.cn/i.test(config.baseUrl))
    && !/thinking/i.test(model);
}

async function buildCategoryMessageContent(
  evidence: CategoryResolutionEvidence,
  candidates: CategoryCandidate[],
  encodeImage: (path: string, maxDimension: number) => Promise<string>,
): Promise<ChatMessageContent> {
  const imagePaths = (evidence.imagePaths ?? []).filter(Boolean).slice(0, MAX_CATEGORY_IMAGES);
  const imageParts: Array<{ type: "image_url"; image_url: { url: string } }> = [];
  for (const path of imagePaths) {
    try {
      const url = await encodeImage(path, CATEGORY_VISION_MAX_DIMENSION);
      imageParts.push({ type: "image_url", image_url: { url } });
    } catch {
      // 单张图片不可读时跳过，保留其余代表图或自动降级为纯文本。
    }
  }
  const text = promptText(evidence, candidates, imageParts.length > 0);
  if (!imageParts.length) return text;
  return [{ type: "text", text }, ...imageParts];
}

function scopeRoleLabel(evidence: CategoryResolutionEvidence): {
  role: string;
  guidance: string[];
} {
  const scope = detectEvidenceScope(evidence);
  if (scope === "women-shoes") {
    return {
      role: "SHEIN US 女鞋类目审核专家",
      guidance: [
        "女鞋重点观察实物轮廓：鞋帮高度（及踝/短靴 vs 中筒靴 vs 及膝靴/过膝靴）、是否露趾/露跟（穆勒鞋 vs 乐福鞋 vs 平底单鞋）、跟型与鞋底（高跟 vs 坡跟/厚底 vs 平底）、是否毛绒居家拖鞋（勿被标题里的“夏季/沙滩凉鞋”误导归入凉鞋）以及是否真正的专业户外运动/工作安全鞋。",
      ],
    };
  }
  if (scope === "women-apparel") {
    return {
      role: "SHEIN US 女装类目审核专家",
      guidance: [
        "女装重点观察实物结构：单件 vs 套装、上下装形态（连衣裙 vs 半身裙 vs 连体裤）、领袖与面料形态（T恤/上衣 vs 衬衫 vs 卫衣 vs 针织毛衣）、外套厚度（夹克/西装 vs 大衣/羽绒服/棉服）、裤型（牛仔裤 vs 休闲长裤 vs 短裤）以及家居睡衣 vs 外穿服装。",
      ],
    };
  }
  if (scope === "women-accessories") {
    return {
      role: "SHEIN US 女士配饰与胸针类目审核专家",
      guidance: [
        "女士配饰重点区分胸针/胸花/领针与耳环、项链、手链、发夹、包挂、鞋扣及服装纽扣：若商品主体为带别针/扣针的服饰装饰品，应归入服饰装饰品 > 女士配饰 > 女士胸针，勿被标题里的穿搭词（如西装、大衣、毛衣）误导归入女装。",
      ],
    };
  }
  return {
    role: "SHEIN US 电商类目审核专家",
    guidance: [
      "重点依据商品实物形态、核心功能与穿着/使用场景匹配最贴合的末级类目，排除非主体配件和周边用品。",
    ],
  };
}

function promptText(
  evidence: CategoryResolutionEvidence,
  candidates: CategoryCandidate[],
  hasImages: boolean,
): string {
  const { role, guidance } = scopeRoleLabel(evidence);
  const brief = evidence.visualBrief;
  const lines = [
    `你是 ${role}。请根据商品证据，从给定的 SHEIN 末级类目候选中选出最匹配的前 1-3 个类目并按匹配度从高到低排序。`,
    ...(hasImages
      ? [
          "证据优先级（从高到低）：1. 商品实拍图 > 2. 来源类目路径与来源参数 > 3. 来源标题。",
          "来源标题常包含堆砌词、季节词或蹭流量词（例如毛毛居家拖鞋标题写“夏季沙滩凉鞋”），标题与实拍图冲突时必须以实拍图为准。",
        ]
      : [
          "证据优先级（从高到低）：1. 来源类目路径与来源参数 > 2. 商品标题（警惕标题中的堆砌词与蹭流量词）。",
        ]),
    ...guidance,
    `商品标题：${evidence.title || "（缺失）"}`,
    `来源类目：${evidence.sourceCategoryPath?.join(" > ") || evidence.sourceCategoryName || "（缺失）"}`,
    `内部标准类目（仅供参考，可能存在偏差）：${evidence.standardCategoryId ?? "（未识别）"}`,
    ...(brief?.productPositioning ? [`视觉定位：${brief.productPositioning}`] : []),
    ...(brief?.silhouetteAndDetails?.length ? [`视觉外观细节：${brief.silhouetteAndDetails.join("；")}`] : []),
    ...(brief?.wearingOccasions?.length ? [`视觉场景：${brief.wearingOccasions.join("、")}`] : []),
    ...(brief?.misleadingSourceTerms?.length
      ? [`已识别的标题误导词（请忽略）：${brief.misleadingSourceTerms.join("、")}`]
      : []),
    ...(evidence.sourceAttributeNames?.length
      ? [`来源参数：${evidence.sourceAttributeNames.join("、")}`]
      : []),
    ...(evidence.sourceAttributeValues?.length
      ? [`来源参数取值：${evidence.sourceAttributeValues.join("；")}`]
      : []),
    "候选末级类目（只能从中选择 categoryId）：",
    ...candidates.map((candidate) =>
      `- ${candidate.categoryId} | ${candidate.path.join(" > ")}`),
    "置信度标尺：非常明确且特征完全吻合给 0.85-0.98；存在相近候选需人工复核给 0.60-0.80；证据不足给 0.00-0.50。",
    "不要引入候选列表之外的 categoryId，也不要编造看不见的材质、品牌或认证。",
    "严格只输出 JSON，不要输出其他文字：",
    '{"items":[{"categoryId":"<候选 ID>","confidence":0到1之间的小数,"reason":"简短判断依据"},...]}',
    "只返回最匹配的前 1 到 3 个候选，按 confidence 从高到低排序。",
  ];
  return lines.join("\n");
}

async function buildFieldMessageContent(
  evidence: CategoryResolutionEvidence,
  fields: AiFieldChoiceInput["fields"],
  encodeImage: (path: string, maxDimension: number) => Promise<string>,
): Promise<ChatMessageContent> {
  const imagePaths = (evidence.imagePaths ?? []).filter(Boolean).slice(0, 2);
  const encoded = await Promise.all(
    imagePaths.map(async (path) => {
      try {
        return await encodeImage(path, FIELD_VISION_MAX_DIMENSION);
      } catch {
        // 单张图片不可读时自动降级为纯文本。
        return undefined;
      }
    }),
  );
  const imageParts: Array<{ type: "image_url"; image_url: { url: string } }> = encoded
    .filter((url): url is string => Boolean(url))
    .map((url) => ({ type: "image_url", image_url: { url } }));
  const text = fieldPromptText(evidence, fields, imageParts.length > 0);
  if (!imageParts.length) return text;
  return [{ type: "text", text }, ...imageParts];
}

function fieldPromptText(
  evidence: CategoryResolutionEvidence,
  fields: AiFieldChoiceInput["fields"],
  hasImages = false,
): string {
  const { role } = scopeRoleLabel(evidence);
  const scope = detectEvidenceScope(evidence);
  const brief = evidence.visualBrief;
  const visualRule = scope === "women-accessories"
    ? "2. 胸针造型母题/形状、电镀色调、装饰工艺（仿珍珠/水钻/滴油/布艺）、风格与搭配场合等视觉属性，可结合商品图片、标题与视觉定位直接判断并给出合理置信度。"
    : "2. 外观、款式、跟型、鞋头、细节、风格、场合、季节、类型、尺码贴合度等视觉或常规穿着属性，可结合商品图片、标题与视觉定位直接判断并给出合理置信度。";
  const unverifiedRule = scope === "women-accessories"
    ? "3. 认证、产地、条码、品牌、敏感类别以及贵金属/天然宝石成分（如纯银、18K金、天然珍珠、真钻），只有在来源证据明确出现时才能选择，否则省略该字段。"
    : "3. 认证、产地、条码、品牌、敏感类别以及无法从图片或参数确认的具体材质，只有在来源证据中出现相同或等价信息时才能选择，否则省略该字段。";
  const lines = [
    `你是 ${role}。请根据来源商品证据${hasImages ? "与商品实拍图" : ""}，为下面每个 SHEIN 属性从平台枚举中选择最合适的一项。`,
    `商品标题：${evidence.title || "（缺失）"}`,
    `来源类目：${evidence.sourceCategoryPath?.join(" > ") || evidence.sourceCategoryName || "（缺失）"}`,
    `内部标准类目：${evidence.standardCategoryId ?? "（未识别）"}`,
    ...(brief?.productPositioning ? [`视觉定位：${brief.productPositioning}`] : []),
    ...(brief?.silhouetteAndDetails?.length ? [`视觉外观细节：${brief.silhouetteAndDetails.join("；")}`] : []),
    ...(brief?.wearingOccasions?.length ? [`视觉场景：${brief.wearingOccasions.join("、")}`] : []),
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
    visualRule,
    unverifiedRule,
    "4. 无法可靠判断的字段直接省略，不要用默认值凑数。",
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
  const rawText = typeof content === "string" ? content : "";
  const text = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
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
    const detail = await readProviderErrorDetail(response);
    throw new CategoryAiError(
      `The category AI provider rejected the request with ${response.status}${detail ? `: ${detail}` : "."}`,
      response.status >= 429,
      response.status,
    );
  }
  return await response.json();
}

async function readProviderErrorDetail(response: Response): Promise<string> {
  try {
    const raw = (await response.text()).trim();
    if (!raw) return "";
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: unknown }; message?: unknown };
      const message = typeof parsed.error?.message === "string"
        ? parsed.error.message
        : typeof parsed.message === "string"
          ? parsed.message
          : "";
      if (message.trim()) return message.trim().slice(0, 200);
    } catch {
      // 非 JSON 响应直接截断展示。
    }
    return raw.slice(0, 200);
  } catch {
    return "";
  }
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

async function defaultEncodeImage(path: string, maxDimension: number): Promise<string> {
  const { data } = await sharp(path)
    .rotate()
    .resize({ width: maxDimension, height: maxDimension, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer({ resolveWithObject: true });
  return `data:image/jpeg;base64,${data.toString("base64")}`;
}
