import sharp from "sharp";
import type { CollectedProduct } from "./collection-service-import.js";
import {
  readVisionClassifierConfig,
  type VisionClassifierConfig,
} from "./vision-classifier-config.js";

const VISION_STYLE_MAX_DIMENSION = 512;
const MAX_REPRESENTATIVE_IMAGES = 2;
const MAX_VISUAL_TAGS = 12;
const MAX_BRIEF_ITEMS = 6;
export const draftCopyVisualBriefVersion = "visual-brief-v3";

export interface VisualStyleTagsResult {
  tags: string[];
  extractedAt: string;
  model: string;
  briefVersion?: "visual-brief-v2" | typeof draftCopyVisualBriefVersion;
  productPositioning?: string;
  silhouetteAndDetails?: string[];
  wearingOccasions?: string[];
  occasionSuggestion?: string;
  misleadingSourceTerms?: string[];
}

export interface DraftCopyVisionBoundary {
  extractStyleTags(product: CollectedProduct, now: Date): Promise<VisualStyleTagsResult | undefined>;
}

interface DraftCopyVisionDependencies {
  fetchImpl?: typeof fetch;
  encodeImage?: (path: string, maxDimension: number) => Promise<string>;
}

/**
 * 为英文文案生成提取客观的视觉款式特征（如鞋头、跟型、领型、袖型、工艺细节）。
 * 只基于可配置视觉模型工作；未配置密钥、读图失败或模型异常时返回 undefined，
 * 让文案作业自动降级为纯文本证据生成。
 */
export function createDraftCopyVision(
  config: VisionClassifierConfig | undefined = readVisionClassifierConfig(),
  deps: DraftCopyVisionDependencies = {},
): DraftCopyVisionBoundary | undefined {
  if (!config) return undefined;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const encodeImage = deps.encodeImage ?? defaultEncodeImage;
  let visionUnsupported = false;
  return {
    async extractStyleTags(product, now) {
      if (visionUnsupported) return undefined;
      const images = pickRepresentativeImages(product);
      if (!images.length) return undefined;
      const encodedUrls = await Promise.all(
        images.map(async (image) => {
          try {
            return await encodeImage(image.localPath, VISION_STYLE_MAX_DIMENSION);
          } catch {
            // 单张图片不可读时跳过，保留其余代表图。
            return undefined;
          }
        }),
      );
      const imageParts = encodedUrls
        .filter((url): url is string => Boolean(url))
        .map((url) => ({ type: "image_url" as const, image_url: { url } }));
      if (!imageParts.length) return undefined;
      const content: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> = [
        { type: "text", text: styleExtractionPrompt(product) },
        ...imageParts,
      ];
      const models = [config.model, ...(config.fallbackModels ?? [])];
      let allRejectedMultimodal = true;
      for (const model of models) {
        try {
          const body: Record<string, unknown> = {
            model,
            temperature: 0,
            messages: [{ role: "user", content }],
          };
          if ((config.provider === "zhipu" || /bigmodel\.cn/i.test(config.baseUrl)) && !/thinking/i.test(model)) {
            body.thinking = { type: "disabled" };
          }
          const payload = await postVisionRequest(config, body, fetchImpl);
          allRejectedMultimodal = false;
          const brief = parseVisualBrief(payload);
          if (brief) {
            return { ...brief, extractedAt: now.toISOString(), model };
          }
        } catch (error) {
          if (!(error instanceof VisionHttpError && (error.status === 400 || error.status === 422))) {
            allRejectedMultimodal = false;
          }
          // 当前模型失败时继续尝试备选模型；全部失败由调用方降级为纯文本生成。
        }
      }
      if (allRejectedMultimodal) {
        visionUnsupported = true;
      }
      return undefined;
    },
  };
}

function pickRepresentativeImages(product: CollectedProduct) {
  const rank = (role: string | null): number => {
    if (role === "main") return 0;
    if (role === "sku") return 1;
    if (role === "detail") return 2;
    if (role === "gallery") return 3;
    return 4;
  };
  const seenPaths = new Set<string>();
  return [...product.resources]
    .filter((resource) => resource.kind === "image" && Boolean(resource.localPath))
    .sort((left, right) => rank(left.role) - rank(right.role))
    .filter((resource) => {
      if (seenPaths.has(resource.localPath)) return false;
      seenPaths.add(resource.localPath);
      return true;
    })
    .slice(0, MAX_REPRESENTATIVE_IMAGES);
}

function isBroochProduct(product: CollectedProduct): boolean {
  if (product.standardCategoryId?.startsWith("women-accessories")) return true;
  const categoryText = [
    product.sourceCategory?.name ?? "",
    ...(product.sourceCategory?.path ?? []),
  ].join(" ");
  const keyword = /(?:女士胸针|胸针|胸花|领针|防走光胸针|防走光扣|丝巾扣|brooch(?:es)?|lapel[\s-]?pins?|enamel[\s-]?pins?|collar[\s-]?pins?|scarf[\s-]?pins?|badge[\s-]?pins?|breastpins?|corsages?)/i;
  if (keyword.test(categoryText)) return true;
  const titleWithoutGift = (product.title.text ?? "").replace(/(?:赠送|附赠|送|赠|搭配|配|含|带)(?:胸针|胸花|别针)/g, "");
  return keyword.test(titleWithoutGift);
}

export function styleExtractionPrompt(product: CollectedProduct): string {
  if (isBroochProduct(product)) {
    return [
      "你是 SHEIN US 美区女士配饰/胸针资深视觉买手。请先完整观察图片里的胸针实物，再参照中文来源标题，提炼一份用于撰写地道美区爆款英文文案的视觉买手简报。",
      `中文来源标题（仅用于对照查错，勿盲从）：${product.title.text || "（无）"}`,
      "输出字段要求：",
      "1. productPositioning：用 3-7 个地道美式英文词精准定义这款胸针在 SHEIN US 的核心定位（例如 \"vintage faux pearl flower brooch pin\" 或 \"gold-tone rhinestone bow lapel pin\"），禁止使用 \"anti-exposure\"、\"niche luxury\" 等中式直译词。",
      `2. tags：最多 ${MAX_VISUAL_TAGS} 个简短客观英文款式特征标签（1-4 个单词），描述造型母题（flower / camellia / bow / butterfly / geometric）、可见工艺与色调（faux pearl / rhinestone / enamel / gold-tone / silver-tone / fabric）及结构（safety pin / collar pin / pin-back）。`,
      `3. silhouetteAndDetails：最多 ${MAX_BRIEF_ITEMS} 条英文视觉外观细节短语（例如花瓣层叠轮廓、仿珍珠镶嵌、密镶水钻、电镀金属边、背面别针/扣针结构）。看不清的细节省略。`,
      "4. wearingOccasions：最多 4 条符合胸针风格的搭配或礼赠场景短语（例如 \"coat lapel\", \"blazer accent\", \"scarf pin\", \"dress styling\", \"wedding & formal gifting\"）。",
      "5. occasionSuggestion：从胸针款式判断一个有依据的搭配场景，写成一句美式英文建议，以 Wear 或 Style 开头；证据不足时返回 null。",
      "6. misleadingSourceTerms：列出中文来源标题中与实拍图不符、属于营销水词或未经核验的材质宣称（例如 \"防走光\"、\"小众轻奢\"、\"高档\"、\"2026新款\"、\"纯银\"、\"18K金\"、\"天然珍珠\"、\"真钻\"）。",
      "严格约束：严禁猜测看不见的真实贵金属或宝石成分（不要写 real pearl / freshwater pearl / 18k gold / 925 sterling silver / real diamond），肉眼可见的外观质感统一用 faux pearl / rhinestone / gold-tone / silver-tone / enamel / alloy。",
      '严格只输出 JSON：{"productPositioning":"<短语>","tags":["<tag1>"],"silhouetteAndDetails":["<detail1>"],"wearingOccasions":["<occasion1>"],"occasionSuggestion":null,"misleadingSourceTerms":["<误导词1>"]}',
    ].join("\n");
  }
  return [
    "你是 SHEIN US 美区女鞋/女装资深视觉买手。请先完整观察图片里的商品实物，再参照中文来源标题，提炼一份用于撰写地道美区爆款英文文案的视觉买手简报。",
    `中文来源标题（仅用于对照查错，勿盲从）：${product.title.text || "（无）"}`,
    "输出字段要求：",
    "1. productPositioning：用 3-7 个地道美式英文词精准定义这款单品在 SHEIN US 的核心定位（例如 \"fluffy faux fur platform wedge slides\" 或 \"minimalist square-toe block-heel loafers\"），禁止使用 \"home shoes\" 等中式直译词。",
    `2. tags：最多 ${MAX_VISUAL_TAGS} 个简短客观英文款式特征标签（1-4 个单词），只描述肉眼清晰可见的结构、廓形、鞋头、鞋底/跟型（如 platform / platform wedge / chunky sole / flat sole）、闭合方式、毛绒/纹理或装饰。`,
    `3. silhouetteAndDetails：最多 ${MAX_BRIEF_ITEMS} 条英文视觉外观细节短语（例如全包毛绒鞋底、蓬松毛绒鞋面、厚底坡跟、露趾/包头、搭扣或缝线特征）。`,
    "女鞋优先辨认细分鞋型和最醒目的 2–3 个构造或装饰细节。只有实拍足以确认同款同色款主色时才加 `Primary color: <color>`，装饰五金颜色和不同色款不要当成同一主色。看不清的细节省略。",
    `4. wearingOccasions：最多 4 条符合照片氛围的地道美区穿着场景短语（例如 \"indoor lounging\", \"cozy home wear\", \"casual outdoor styling\"；毛绒鞋严禁输出 beach / summer pool）。`,
    "5. occasionSuggestion：从实拍中的上脚环境、动作或清楚可见的鞋款构造判断一个有依据的适用场合、环境或气候，写成一句美式英文建议，以 Wear 或 Reach for 开头。比如日常上脚可支持 casual weekend outings；清楚可见的露趾凉鞋可支持 warm-weather wear。只写证据支持的一项，省略衣物搭配。仅有布景、看不清结构或不能可靠判断时返回 null。不要用背景猜测具体活动和天气，也不要推断防水、防滑、保暖等级或运动性能。",
    `6. misleadingSourceTerms：列出中文来源标题中与实拍图明显不符、自相矛盾或属于营销水词的片段（例如 \"2026新款\"、\"跨境现货\"，或毛毛拖鞋标题里硬塞的 \"夏季\"、\"沙滩\"、\"海边凉鞋\"）。`,
    "严格约束：严禁猜测看不见的真实材质成分（不要写 genuine leather/real silk/100% cotton/PU）、品牌名、产地、舒适度或安全认证；但肉眼清晰可见的外观质感请使用地道美式外观词（如 faux suede、faux leather、patent、faux fur、mesh、braided、knit，不要写 sueded texture / glossy surface 等生硬词）。",
    '严格只输出 JSON：{"productPositioning":"<短语>","tags":["<tag1>"],"silhouetteAndDetails":["<detail1>"],"wearingOccasions":["<occasion1>"],"occasionSuggestion":null,"misleadingSourceTerms":["<误导词1>"]}',
  ].join("\n");
}

function parseVisualBrief(
  payload: unknown,
): Omit<VisualStyleTagsResult, "extractedAt" | "model"> | undefined {
  const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> })
    ?.choices?.[0]?.message?.content;
  const rawText = typeof content === "string" ? content : "";
  const text = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return undefined;
  try {
    const parsed = JSON.parse(json) as {
      productPositioning?: unknown;
      tags?: unknown;
      silhouetteAndDetails?: unknown;
      wearingOccasions?: unknown;
      occasionSuggestion?: unknown;
      misleadingSourceTerms?: unknown;
    };
    const productPositioning = typeof parsed.productPositioning === "string"
      ? parsed.productPositioning.trim().replaceAll(/\s+/g, " ") || undefined
      : undefined;
    const silhouetteAndDetails = normalizeBriefList(parsed.silhouetteAndDetails, MAX_BRIEF_ITEMS);
    const wearingOccasions = normalizeBriefList(parsed.wearingOccasions, 4);
    const occasionSuggestion = typeof parsed.occasionSuggestion === "string" ? parsed.occasionSuggestion.trim() : "";
    const misleadingSourceTerms = normalizeBriefList(parsed.misleadingSourceTerms, MAX_BRIEF_ITEMS);
    let tags = normalizeBriefList(parsed.tags, MAX_VISUAL_TAGS);
    if (!tags.length && silhouetteAndDetails.length) {
      tags = silhouetteAndDetails.slice(0, MAX_VISUAL_TAGS);
    } else if (!tags.length && productPositioning) {
      tags = [productPositioning];
    }
    if (!tags.length && !productPositioning) return undefined;
    return {
      tags,
      briefVersion: draftCopyVisualBriefVersion,
      ...(productPositioning ? { productPositioning } : {}),
      ...(silhouetteAndDetails.length ? { silhouetteAndDetails } : {}),
      ...(wearingOccasions.length ? { wearingOccasions } : {}),
      ...(/^(?:wear|reach for)\b[^\r\n]{1,159}[.!]$/i.test(occasionSuggestion) ? { occasionSuggestion } : {}),
      ...(misleadingSourceTerms.length ? { misleadingSourceTerms } : {}),
    };
  } catch {
    return undefined;
  }
}

function normalizeBriefList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const items: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string") continue;
    const normalized = raw.trim().replaceAll(/\s+/g, " ");
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(normalized);
    if (items.length >= limit) break;
  }
  return items;
}

async function postVisionRequest(
  config: VisionClassifierConfig,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const response = await fetchImpl(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new VisionHttpError(response.status);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

class VisionHttpError extends Error {
  constructor(readonly status: number) {
    super(`Vision style extraction failed with HTTP ${status}.`);
    this.name = "VisionHttpError";
  }
}

async function defaultEncodeImage(path: string, maxDimension: number): Promise<string> {
  const { data } = await sharp(path)
    .rotate()
    .resize({ width: maxDimension, height: maxDimension, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 78 })
    .toBuffer({ resolveWithObject: true });
  return `data:image/jpeg;base64,${data.toString("base64")}`;
}
