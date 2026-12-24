import sharp from "sharp";
import type { CollectedProduct } from "./collection-service-import.js";
import {
  isColorAxis,
  type MediaClassification,
  type MediaColorClassificationResult,
} from "./media-color-classifier.js";
import {
  visionClassifierConfigurationId,
  type VisionClassifierConfig,
} from "./vision-classifier-config.js";

/**
 * 云端视觉分类的修订版本；平台商品池内容 >= 本版本视为已完成视觉精修。
 * 版本 5 起同时标注穿戴场景并据此生成方块图/色块图。
 */
export const VISION_MEDIA_COLOR_CLASSIFIER_VERSION = 5;

/** worker 持久化作业类型：对平台商品池条目做视觉颜色精修。 */
export const VISION_CLASSIFIER_JOB_KIND = "platform_product_media_color_vision";

const CANDIDATES_PER_REQUEST = 8;
const REFERENCE_IMAGES_PER_COLOR = 2;
const CANDIDATE_MAX_DIMENSION = 512;
const REFERENCE_MAX_DIMENSION = 192;

export class VisionClassifierError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(code: string, detail: string, retryable: boolean) {
    super(`${code}: ${detail}`);
    this.name = "VisionClassifierError";
    this.code = code;
    this.retryable = retryable;
  }
}

/** 认领时写入的占位分类：不猜色，等 worker 用视觉模型精修。 */
export function pendingVisionClassification(
  now: Date,
  config?: VisionClassifierConfig,
): MediaClassification {
  return {
    version: 0,
    status: "pending",
    completedAt: now.toISOString(),
    method: "vision",
    ...(config ? {
      provider: config.provider,
      model: config.model,
      configurationId: visionClassifierConfigurationId(config),
    } : {}),
    reason: "awaiting_vision_classification",
  };
}

/** 认领时使用的空归属结果：只有占位分类、没有任何颜色猜测。 */
export function pendingVisionMediaResult(
  now: Date,
  config?: VisionClassifierConfig,
): MediaColorClassificationResult {
  return { assignments: new Map(), classification: pendingVisionClassification(now, config) };
}

/** 云端模式下，平台商品是否仍缺少视觉精修结果（派发前护栏使用）。 */
export function visionClassificationRequired(
  classification: MediaClassification | undefined,
  config?: VisionClassifierConfig,
): boolean {
  if (!config) return false;
  if ((classification?.version ?? 0) < VISION_MEDIA_COLOR_CLASSIFIER_VERSION) return true;
  if (classification?.status === "pending" || classification?.status === "failed") return true;
  return classification?.configurationId !== visionClassifierConfigurationId(config);
}

export function visionClassifierJobId(
  platformProductId: string,
  config: VisionClassifierConfig,
): string {
  return `${VISION_CLASSIFIER_JOB_KIND}:${platformProductId}:v${VISION_MEDIA_COLOR_CLASSIFIER_VERSION}:${visionClassifierConfigurationId(config)}`;
}

interface ClassifierDependencies {
  now?: () => Date;
  fetchImpl?: typeof fetch;
  encodeImage?: (path: string, maxDimension: number) => Promise<string>;
}

/**
 * 用云端视觉模型把主图/详情图归入颜色规格。
 * 只有配置了视觉分类密钥时调用；任何失败都以 VisionClassifierError 抛出，
 * 由调用方决定重试或回退，绝不把错误猜测写入修订。
 */
export async function classifyProductMediaWithVision(
  product: CollectedProduct,
  config: VisionClassifierConfig,
  deps: ClassifierDependencies = {},
): Promise<MediaColorClassificationResult> {
  const now = (deps.now ?? (() => new Date()))();
  const colorAxis = product.variants.axes.find(isColorAxis);
  if (!colorAxis) {
    return { assignments: new Map(), classification: classification("unsupported", "color_axis_missing", colorAxisCodeFor(product), now, config) };
  }
  const colorValues = colorAxis.values;
  const encodeImage = deps.encodeImage ?? defaultEncodeImage;
  const resourceById = new Map(product.resources.map((resource) => [resource.resourceId, resource]));
  const references = await collectReferenceImages(product, colorAxis.code, colorValues.map((value) => value.valueId), resourceById, encodeImage);
  const exactReferenceColors = collectExactReferenceColors(
    product,
    colorAxis.code,
    colorValues.map((value) => value.valueId),
    resourceById,
  );
  const assignments = new Map<string, string>();
  const scenes = new Map<string, "worn" | "flat">();
  const candidates = product.resources.filter((resource) =>
    resource.kind === "image"
    && resource.role !== "sku"
    && ["main", "gallery", "detail", null].includes(resource.role)
    && resourceById.has(resource.resourceId),
  ).filter((resource) => {
    const exactColor = exactReferenceColors.get(resource.sha256);
    if (!exactColor) return true;
    assignments.set(resource.resourceId, exactColor);
    return false;
  });
  if (!candidates.length) {
    return { assignments, scenes, classification: classification("ready", undefined, colorAxis.code, now, config) };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  let usedModel: string | undefined;
  for (let offset = 0; offset < candidates.length; offset += CANDIDATES_PER_REQUEST) {
    const chunk = candidates.slice(offset, offset + CANDIDATES_PER_REQUEST);
    const chunkResult = await classifyChunk(config, {
      colorValues,
      references,
      candidates: chunk,
      encodeImage,
      fetchImpl,
    });
    for (const [resourceId, colorValueId] of chunkResult.assignments) {
      if (colorValues.some((value) => value.valueId === colorValueId)) {
        assignments.set(resourceId, colorValueId);
      }
    }
    for (const [resourceId, scene] of chunkResult.scenes) scenes.set(resourceId, scene);
    usedModel = chunkResult.model;
  }
  return {
    assignments,
    scenes,
    classification: classification("ready", undefined, colorAxis.code, now, config, usedModel),
  };
}

async function collectReferenceImages(
  product: CollectedProduct,
  colorAxisCode: string,
  colorValueIds: string[],
  resourceById: Map<string, CollectedProduct["resources"][number]>,
  encodeImage: (path: string, maxDimension: number) => Promise<string>,
): Promise<Map<string, string[]>> {
  const candidateRefIds = new Map<string, Set<string>>(colorValueIds.map((valueId) => [valueId, new Set<string>()]));
  for (const sku of product.variants.skus) {
    const colorValueId = sku.selections?.find((selection) => selection.axisCode === colorAxisCode)?.valueId;
    if (!colorValueId || !candidateRefIds.has(colorValueId)) continue;
    for (const resourceId of sku.imageResourceIds ?? []) candidateRefIds.get(colorValueId)!.add(resourceId);
  }
  for (const resource of product.resources) {
    if (resource.kind === "image" && resource.role === "sku" && resource.skcId && candidateRefIds.has(resource.skcId)) {
      candidateRefIds.get(resource.skcId)!.add(resource.resourceId);
    }
  }
  const references = new Map<string, string[]>();
  for (const [valueId, resourceIds] of candidateRefIds) {
    const images: string[] = [];
    for (const resourceId of [...resourceIds].slice(0, REFERENCE_IMAGES_PER_COLOR)) {
      const resource = resourceById.get(resourceId);
      if (!resource || resource.kind !== "image") continue;
      try {
        images.push(await encodeImage(resource.localPath, REFERENCE_MAX_DIMENSION));
      } catch {
        // 单张参考图不可读不影响整件商品分类。
      }
    }
    if (images.length) references.set(valueId, images);
  }
  return references;
}

function collectExactReferenceColors(
  product: CollectedProduct,
  colorAxisCode: string,
  colorValueIds: string[],
  resourceById: Map<string, CollectedProduct["resources"][number]>,
): Map<string, string> {
  const validColors = new Set(colorValueIds);
  const colorsByHash = new Map<string, Set<string>>();
  const add = (resourceId: string, colorValueId: string) => {
    const resource = resourceById.get(resourceId);
    if (!resource || resource.kind !== "image") return;
    const colors = colorsByHash.get(resource.sha256) ?? new Set<string>();
    colors.add(colorValueId);
    colorsByHash.set(resource.sha256, colors);
  };
  for (const sku of product.variants.skus) {
    const colorValueId = sku.selections?.find((selection) => selection.axisCode === colorAxisCode)?.valueId;
    if (!colorValueId || !validColors.has(colorValueId)) continue;
    for (const resourceId of sku.imageResourceIds ?? []) add(resourceId, colorValueId);
  }
  for (const resource of product.resources) {
    if (resource.kind === "image" && resource.role === "sku" && resource.skcId && validColors.has(resource.skcId)) {
      add(resource.resourceId, resource.skcId);
    }
  }
  return new Map(
    [...colorsByHash]
      .filter(([, colors]) => colors.size === 1)
      .map(([hash, colors]) => [hash, [...colors][0]!] as const),
  );
}

async function classifyChunk(
  config: VisionClassifierConfig,
  input: {
    colorValues: Array<{ valueId: string; label: string }>;
    references: Map<string, string[]>;
    candidates: CollectedProduct["resources"];
    encodeImage: (path: string, maxDimension: number) => Promise<string>;
    fetchImpl: typeof fetch;
  },
): Promise<{
  assignments: Array<[string, string]>;
  scenes: Array<[string, "worn" | "flat"]>;
  model: string;
}> {
  const content: Array<Record<string, unknown>> = [{
    type: "text",
    text: promptText(input.colorValues, input.candidates.length),
  }];
  for (const [valueId, images] of input.references) {
    const label = input.colorValues.find((value) => value.valueId === valueId)?.label ?? valueId;
    for (const dataUrl of images) {
      content.push({ type: "text", text: `参考图（颜色 ${label}）：` });
      content.push({ type: "image_url", image_url: { url: dataUrl } });
    }
  }
  const candidateIndexes: number[] = [];
  for (let index = 0; index < input.candidates.length; index += 1) {
    const resource = input.candidates[index]!;
    let dataUrl: string;
    try {
      dataUrl = await input.encodeImage(resource.localPath, CANDIDATE_MAX_DIMENSION);
    } catch {
      continue; // 单张候选图不可读则跳过该图。
    }
    content.push({ type: "text", text: `候选图 c${index + 1}：` });
    content.push({ type: "image_url", image_url: { url: dataUrl } });
    candidateIndexes.push(index);
  }
  const models = [config.model, ...(config.fallbackModels ?? [])];
  let lastError: unknown;
  for (const model of models) {
    const body = {
      model,
      messages: [{ role: "user", content }],
      temperature: 0.1,
    };
    try {
      const payload = await postChatCompletion(config, body, input.fetchImpl);
      const items = parseItems(payload, input.candidates.length);
      const assignments = items.flatMap((item) =>
        item.color && input.colorValues.some((value) => value.valueId === item.color)
          ? [[input.candidates[item.index]!.resourceId, item.color] as [string, string]]
          : []);
      // 场景标注只用于挑选方块图，缺失或解析不出时不影响颜色归属。
      const scenes = items.flatMap((item) => item.scene
        ? [[input.candidates[item.index]!.resourceId, item.scene] as [string, "worn" | "flat"]]
        : []);
      return { assignments, scenes, model };
    } catch (error) {
      if (error instanceof VisionClassifierError && error.retryable) {
        lastError = error;
        continue; // 免费档过载时自动降级到下一个模型。
      }
      // 已经出现过可重试错误（例如主模型 429）时，回退模型自己的限制类错误
      // （例如图片数量上限返回 400）不能把它顶成永久失败，继续试下一个模型，
      // 最后仍把可重试错误抛出去，让作业按退避重试。
      if (lastError !== undefined && error instanceof VisionClassifierError) continue;
      throw error;
    }
  }
  throw lastError;
}

function promptText(colorValues: Array<{ valueId: string; label: string }>, candidateCount: number): string {
  const palette = colorValues.map((value) => `${value.label}（编号 ${value.valueId}）`).join("；");
  return [
    "这是一件待上架商品，需要把能明确判断颜色的商品图归入下面的颜色规格：",
    palette + "。",
    `接下来先给若干张参考图（每种颜色至多 2 张），随后是 ${candidateCount} 张候选图（按顺序标为 c1..c${candidateCount}）。`,
    "逐张独立比较候选图与参考图，不要因为相邻图片外观或顺序相近就沿用上一张的颜色。",
    "判断前必须检查整张候选图，包括角落、小缩略图和拼图区域；只要图中出现两个或更多商品颜色规格，即使其中一个是大图或主视觉，也不能归入单一颜色。",
    "只有目标商品的鞋面或主体颜色清晰可见、且能唯一对应一个颜色规格时才归类。",
    "以下情况 eligible 必须为 false 且 color 必须填 unassigned：同时展示多个颜色规格；店铺推荐、品牌/认证、尺码表等说明图；没有目标商品；只露出鞋底、内里或其他不足以判断鞋面/主体颜色的局部；以及任何无法可靠判断的情况。",
    "只有 eligible 为 true 的候选图才能填写颜色编号。",
    "同时判断场景：这张图拍到模特穿戴或上脚时 scene 填 worn，只是平铺、挂拍或白底静物时填 flat。",
    "请判断每张候选图中的商品对应哪个颜色规格，严格只输出 JSON，不要输出其他文字：",
    `{"items":[{"candidate":"c1","eligible":true或false,"color":"<eligible 为 true 时填颜色编号 valueId，否则填 unassigned>","scene":"worn或flat"},...]}，且必须覆盖全部候选图。`,
  ].join("\n");
}

async function postChatCompletion(
  config: VisionClassifierConfig,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(
      `${config.baseUrl.replace(/\/$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      },
    );
  } catch (error) {
    const aborted = controller.signal.aborted;
    throw new VisionClassifierError(
      aborted ? "vision_timeout" : "vision_unreachable",
      aborted ? "The vision provider timed out." : `The vision provider could not be reached: ${String(error)}`,
      true,
    );
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    throw classifyHttpError(response.status);
  }
  return await response.json();
}

function classifyHttpError(status: number): VisionClassifierError {
  if (status === 401 || status === 403) {
    return new VisionClassifierError("vision_invalid_key", "The vision provider rejected the API key.", false);
  }
  if (status === 429) {
    return new VisionClassifierError("vision_rate_limited", "The vision provider rate limited the request.", true);
  }
  if (status >= 500) {
    return new VisionClassifierError("vision_unavailable", "The vision provider returned a server error.", true);
  }
  return new VisionClassifierError("vision_bad_request", `The vision provider rejected the request (${status}).`, false);
}

type ParsedItem = { index: number; color?: string; scene?: "worn" | "flat" };

function parseItems(payload: unknown, candidateCount: number): ParsedItem[] {
  const message = readCompletionMessage(payload);
  const parsed = parseJsonObject(message);
  const items = parsed?.items;
  if (!Array.isArray(items)) {
    throw new VisionClassifierError("vision_unparseable", "The vision provider returned no assignment list.", true);
  }
  const parsedItems: ParsedItem[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const key = (item as { candidate?: unknown }).candidate;
    const eligible = (item as { eligible?: unknown }).eligible;
    const color = (item as { color?: unknown }).color;
    const scene = typeof (item as { scene?: unknown }).scene === "string"
      ? (item as { scene: string }).scene.trim().toLowerCase()
      : undefined;
    const match = /^c(\d+)$/.exec(typeof key === "string" ? key.trim() : "");
    if (!match) continue;
    const index = Number(match[1]);
    if (index < 1 || index > candidateCount) continue;
    parsedItems.push({
      index: index - 1,
      ...(eligible === true && typeof color === "string" && color.trim() !== "unassigned"
        ? { color: color.trim() }
        : {}),
      ...(scene === "worn" || scene === "flat" ? { scene } : {}),
    });
  }
  return parsedItems;
}

function readCompletionMessage(payload: unknown): string {
  const choices = (payload as { choices?: Array<{ message?: { content?: unknown } }> })?.choices;
  const content = choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new VisionClassifierError("vision_unparseable", "The vision provider response had no message content.", true);
  }
  return content;
}

function parseJsonObject(text: string): { items?: unknown } | undefined {
  const trimmed = text.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new VisionClassifierError("vision_unparseable", "The vision provider response contained no JSON object.", true);
  }
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    return typeof parsed === "object" && parsed !== null ? parsed as { items?: unknown } : undefined;
  } catch {
    throw new VisionClassifierError("vision_unparseable", "The vision provider response was not valid JSON.", true);
  }
}

async function defaultEncodeImage(path: string, maxDimension: number): Promise<string> {
  const { data } = await sharp(path)
    .rotate()
    .resize({ width: maxDimension, height: maxDimension, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer({ resolveWithObject: true });
  return `data:image/jpeg;base64,${data.toString("base64")}`;
}

function classification(
  status: "ready" | "unsupported",
  reason: string | undefined,
  colorAxisCode: string | undefined,
  now: Date,
  config: VisionClassifierConfig,
  usedModel?: string,
): MediaClassification {
  return {
    version: VISION_MEDIA_COLOR_CLASSIFIER_VERSION,
    status,
    ...(colorAxisCode ? { colorAxisCode } : {}),
    ...(reason ? { reason } : {}),
    completedAt: now.toISOString(),
    method: "vision",
    provider: config.provider,
    model: usedModel ?? config.model,
    configurationId: visionClassifierConfigurationId(config),
  };
}

function colorAxisCodeFor(product: CollectedProduct): string | undefined {
  return product.variants.axes.find(isColorAxis)?.code;
}
