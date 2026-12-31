import { bagChecks, type BagCheck, type BagCheckResult, type VlmComparisonResult } from "./auto-selection-rules.js";

export interface SelectionVlmConfig {
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  fallbackModels: string[];
  timeoutMs: number;
}

export interface SelectionVlmCompareInput {
  category?: string;
  competitorTitle: string;
  competitorPriceUsd: number;
  competitorImageUrl: string;
  supplierTitle: string;
  supplierImageUrl: string;
}

export interface SelectionVlmReviewer {
  readonly model: string;
  compare(input: SelectionVlmCompareInput): Promise<VlmComparisonResult>;
}

/**
 * 读取自动选品视觉对比配置：优先 SELECTION_VLM_*，其次复用仓库共享的 VISION_* 与 ZHIPU_*。
 * 未配置视觉连接时返回 undefined，候选保留给人工复核。
 */
export function readSelectionVlmConfig(
  env: NodeJS.ProcessEnv = process.env,
): SelectionVlmConfig | undefined {
  const dedicatedKey = env.SELECTION_VLM_API_KEY?.trim();
  if (dedicatedKey) {
    return {
      provider: env.SELECTION_VLM_PROVIDER?.trim() || "openai-compatible",
      apiKey: dedicatedKey,
      baseUrl: (env.SELECTION_VLM_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, ""),
      model: env.SELECTION_VLM_MODEL?.trim() || "gpt-4o-mini",
      fallbackModels: parseModels(env.SELECTION_VLM_FALLBACK_MODELS),
      timeoutMs: 25_000,
    };
  }

  const visionKey = env.VISION_API_KEY?.trim();
  const visionProvider = env.VISION_PROVIDER?.trim() || "modelscope";
  if (visionKey && visionProvider.toLowerCase() !== "deepseek" && env.VISION_MODEL?.trim() !== "deepseek-flash") {
    return {
      provider: visionProvider,
      apiKey: visionKey,
      baseUrl: (env.VISION_BASE_URL?.trim() || "https://api-inference.modelscope.cn/v1").replace(/\/$/, ""),
      model: env.VISION_MODEL?.trim() || "Qwen/Qwen3-VL-8B-Instruct",
      fallbackModels: parseModels(env.VISION_FALLBACK_MODELS),
      timeoutMs: 25_000,
    };
  }

  const zhipuKey = env.ZHIPU_API_KEY?.trim();
  if (!zhipuKey) return undefined;
  return {
    provider: "zhipu",
    apiKey: zhipuKey,
    baseUrl: (env.ZHIPU_VISION_BASE_URL?.trim() || "https://open.bigmodel.cn/api/paas/v4").replace(/\/$/, ""),
    model: env.ZHIPU_VISION_MODEL?.trim() || "glm-4.6v-flash",
    fallbackModels: parseModels(env.ZHIPU_VISION_FALLBACK_MODELS),
    timeoutMs: 25_000,
  };
}

export function createSelectionVlmReviewer(
  config: SelectionVlmConfig,
  fetchImpl: typeof fetch = fetch,
): SelectionVlmReviewer {
  return {
    model: config.model,
    async compare(input) {
      if (!input.competitorImageUrl || !input.supplierImageUrl) {
        return {
          status: "error",
          model: config.model,
          error: "Missing competitor or supplier main image URL.",
        };
      }
      const models = [config.model, ...config.fallbackModels];
      let lastError = "VLM request failed.";
      for (const model of models) {
        try {
          const result = await callModelOnce(config, model, input, fetchImpl);
          return result;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }
      return {
        status: "error",
        model: config.model,
        error: lastError.slice(0, 300),
      };
    },
  };
}

async function callModelOnce(
  config: SelectionVlmConfig,
  model: string,
  input: SelectionVlmCompareInput,
  fetchImpl: typeof fetch,
): Promise<VlmComparisonResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  timer.unref?.();

  const prompt = [
    "你是 SHEIN 美国站女鞋、女装、女包和女士胸针选品买手。女包需比对轮廓、开合、五金、背带及可见内部结构，不得从图片断定容量、尺寸或材质成分。请对比图 1（SHEIN 对标竞品）和图 2（1688 候选货源），只输出严格 JSON，不要包含 Markdown 代码块之外的多余文字：",
    input.category === "women_shoes" ? `SHEIN 标题: ${input.competitorTitle}` : `SHEIN 标题: ${input.competitorTitle}（售价 $${input.competitorPriceUsd.toFixed(2)}）`,
    `1688 标题: ${input.supplierTitle}`,
    "",
    "请返回 JSON 对象，字段必须严格为：",
    '{',
    '  "matchLevel": "exact" | "close_variant" | "mismatch",',
    '  "matchNote": "简短中文说明两图是否为同款或近似款（若鞋型/款式完全不同必须标 mismatch 并指出差异）",',
    '  "ipRisk": "none" | "medium" | "high",',
    '  "ipRiskNote": "简短中文说明（如无风险可写 无明显侵权特征；若发现大牌Logo/红底/老花/标志性五金则具体指出）",',
    '  "visualQuality": "good" | "acceptable" | "poor",',
    '  "diffDirection": "upgrade" | "neutral" | "downgrade",',
    '  "diffPoints": ["具体视觉/版型/材质/跟高差异1", "差异2"],',
    ...(input.category === "women_bags" ? [
      '  "bagChecks": {"shape":"unknown","closure":"unknown","straps":"unknown","interior":"unknown","dimensions":"unknown"},',
      '  "summary": "一句话买手结论（<=40字）"',
    ] : ['  "summary": "一句话买手结论（<=40字）"']),
    '}',
    ...(input.category === "women_bags" ? [
      "bagChecks 的每一项用 match、minor_difference、mismatch 或 unknown。尺寸只能依据明确规格。缺少背面、内部或尺寸证据时保留 unknown。",
    ] : []),
    ...(input.category === "women_brooches" ? [
      "女士胸针重点比对：主造型与轮廓（花朵/蝴蝶结/动物/几何等）、工艺与材质（珍珠/水钻/滴油珐琅/合金/布艺）、电镀色系（金/银/玫瑰金）、背面别针/扣合结构；同时重点排查大牌饰品 IP 风险（如双C、四叶草、土星、山茶花等标志性造型）。",
    ] : []),
  ].join("\n");

  try {
    const response = await fetchImpl(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: 900,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: input.competitorImageUrl } },
              { type: "image_url", image_url: { url: input.supplierImageUrl } },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = await response.json() as {
      choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>;
    };
    const choice = payload.choices?.[0];
    if (choice?.finish_reason === "length") throw new Error("VLM comparison output was truncated.");
    const rawContent = choice?.message?.content;
    const text = typeof rawContent === "string"
      ? rawContent
      : Array.isArray(rawContent)
        ? rawContent.map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text ?? "") : "")).join("\n")
        : "";
    const parsed = parseVlmJson(text);
    return {
      status: "completed",
      model,
      ...parsed,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function parseVlmJson(rawText: string): {
  matchLevel: "exact" | "close_variant" | "mismatch";
  matchNote: string;
  ipRisk: "none" | "medium" | "high";
  ipRiskNote: string;
  visualQuality: "good" | "acceptable" | "poor";
  diffDirection: "upgrade" | "neutral" | "downgrade";
  diffPoints: string[];
  bagChecks?: Record<BagCheck, BagCheckResult>;
  summary: string;
} {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("VLM output did not contain a JSON object.");
  }
  const obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  const { matchLevel, ipRisk, visualQuality, diffDirection } = obj;
  if (
    (matchLevel !== "exact" && matchLevel !== "close_variant" && matchLevel !== "mismatch") ||
    (ipRisk !== "none" && ipRisk !== "medium" && ipRisk !== "high") ||
    (visualQuality !== "good" && visualQuality !== "acceptable" && visualQuality !== "poor") ||
    (diffDirection !== "upgrade" && diffDirection !== "neutral" && diffDirection !== "downgrade")
  ) {
    throw new Error("VLM output is missing a valid comparison verdict.");
  }
  const matchNote = typeof obj.matchNote === "string" ? obj.matchNote.trim() : "";
  const diffPoints = Array.isArray(obj.diffPoints)
    ? obj.diffPoints.map((p) => String(p ?? "").trim()).filter(Boolean).slice(0, 4)
    : [];
  const ipRiskNote = typeof obj.ipRiskNote === "string" ? obj.ipRiskNote.trim() : "";
  const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
  const rawChecks = obj.bagChecks && typeof obj.bagChecks === "object"
    ? obj.bagChecks as Record<string, unknown>
    : null;
  const comparisonChecks = rawChecks ? Object.fromEntries(bagChecks.map((key) => {
    const value = rawChecks[key];
    return [key, value === "match" || value === "minor_difference" || value === "mismatch" ? value : "unknown"];
  })) as Record<BagCheck, BagCheckResult> : undefined;
  return {
    matchLevel,
    matchNote,
    ipRisk,
    ipRiskNote,
    visualQuality,
    diffDirection,
    diffPoints,
    ...(comparisonChecks ? { bagChecks: comparisonChecks } : {}),
    summary,
  };
}

function parseModels(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
}
