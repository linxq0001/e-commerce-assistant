import sharp from "sharp";
import type { CollectedProduct } from "./collection-service-import.js";

/** 版本 2 起，分类完成后同时按 SKC 生成方块图和色块图。 */
export const MEDIA_COLOR_CLASSIFIER_VERSION = 2;

export type MediaClassification = {
  version: number;
  status: "ready" | "unsupported" | "failed" | "pending";
  colorAxisCode?: string;
  completedAt: string;
  reason?: string;
  method?: "heuristic" | "vision";
  provider?: string;
  model?: string;
  configurationId?: string;
};

export type MediaColorClassificationResult = {
  assignments: Map<string, string>;
  classification: MediaClassification;
  /**
   * 可选场景标注：资源是否拍到模特穿戴/上脚。生成方块图时优先用穿戴场景图，
   * 本地启发式分类没有语义判断，所以这里为空。
   */
  scenes?: Map<string, "worn" | "flat">;
  /** 被视觉模型识别为包含后期叠加文字而剔除的资源 ID 集合。 */
  excludedTextResourceIds?: Set<string>;
  /** 被文字剔除的图片原本对应的颜色 ID，仅在某颜色无可用非文字图时用于单张兜底。 */
  excludedTextFallbackColors?: Map<string, string>;
};

type Feature = { color: number[]; edges: number[] };

export async function classifyProductMediaByColor(
  product: CollectedProduct,
  now: Date,
): Promise<MediaColorClassificationResult> {
  const colorAxis = product.variants.axes.find(isColorAxis);
  if (!colorAxis) return unsupported(now, "color_axis_missing");

  const resourcesById = new Map(product.resources.map((resource) => [resource.resourceId, resource]));
  const referenceIds = new Map<string, Set<string>>(
    colorAxis.values.map((value) => [value.valueId, new Set<string>()]),
  );
  for (const sku of product.variants.skus) {
    const colorValueId = sku.selections?.find((selection) => selection.axisCode === colorAxis.code)?.valueId;
    if (!colorValueId || !referenceIds.has(colorValueId)) continue;
    for (const resourceId of sku.imageResourceIds ?? []) referenceIds.get(colorValueId)!.add(resourceId);
  }
  for (const resource of product.resources) {
    if (resource.kind === "image" && resource.role === "sku" && resource.skcId && referenceIds.has(resource.skcId)) {
      referenceIds.get(resource.skcId)!.add(resource.resourceId);
    }
  }

  try {
    const prototypes = new Map<string, Feature>();
    for (const value of colorAxis.values) {
      const paths = [...(referenceIds.get(value.valueId) ?? [])]
        .map((resourceId) => resourcesById.get(resourceId))
        .filter((resource) => resource?.kind === "image")
        .map((resource) => resource!.localPath);
      if (!paths.length) continue;
      prototypes.set(value.valueId, averageFeatures(await Promise.all(paths.map(extractFeature))));
    }
    if (!prototypes.size) return unsupported(now, "reference_images_missing", colorAxis.code);

    const candidates = product.resources.filter((resource) =>
      resource.kind === "image" && ["main", "gallery", "detail", null].includes(resource.role),
    );
    const assignments = new Map<string, string>();
    for (const resource of candidates) {
      const feature = await extractFeature(resource.localPath);
      let bestValueId: string | undefined;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const value of colorAxis.values) {
        const prototype = prototypes.get(value.valueId);
        if (!prototype) continue;
        const distance = featureDistance(feature, prototype);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestValueId = value.valueId;
        }
      }
      if (bestValueId) assignments.set(resource.resourceId, bestValueId);
    }
    return {
      assignments,
      classification: {
        version: MEDIA_COLOR_CLASSIFIER_VERSION,
        status: "ready",
        colorAxisCode: colorAxis.code,
        completedAt: now.toISOString(),
      },
    };
  } catch {
    return {
      assignments: new Map(),
      classification: {
        version: MEDIA_COLOR_CLASSIFIER_VERSION,
        status: "failed",
        colorAxisCode: colorAxis.code,
        completedAt: now.toISOString(),
        reason: "image_unreadable",
      },
    };
  }
}

export function isColorAxis(axis: CollectedProduct["variants"]["axes"][number]): boolean {
  return [axis.code, axis.name ?? ""].some((value) => {
    const normalized = value.toLocaleLowerCase().trim().replaceAll(/\s+/g, "");
    return /(^|[-_])(color|colour)([-_]|$)/.test(normalized) || normalized.includes("颜色") || normalized === "色";
  });
}

async function extractFeature(path: string): Promise<Feature> {
  const { data, info } = await sharp(path)
    .rotate()
    .resize(96, 96, { fit: "fill", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixels = Array.from({ length: info.width * info.height }, (_, index) => index);
  const cornerIndexes = [
    0,
    info.width - 1,
    (info.height - 1) * info.width,
    info.width * info.height - 1,
  ];
  const foreground = pixels.filter((index) => {
    const offset = index * 4;
    if ((data[offset + 3] ?? 0) < 128) return false;
    return Math.min(...cornerIndexes.map((cornerIndex) => rgbDistance(data, offset, cornerIndex * 4))) >= 400;
  });
  const sampled = foreground.length >= pixels.length * 0.05
    ? foreground
    : pixels.filter((index) => (data[index * 4 + 3] ?? 0) >= 128);
  const color = new Array<number>(128).fill(0);
  for (const index of sampled) {
    const offset = index * 4;
    const [hue, saturation, value] = rgbToHsv(data[offset]!, data[offset + 1]!, data[offset + 2]!);
    const hueBin = Math.min(7, Math.floor(hue * 8));
    const saturationBin = Math.min(3, Math.floor(saturation * 4));
    const valueBin = Math.min(3, Math.floor(value * 4));
    color[hueBin * 16 + saturationBin * 4 + valueBin]! += 1;
  }
  normalize(color);

  const edges = new Array<number>(9).fill(0);
  const included = new Set(sampled);
  for (let y = 1; y < info.height - 1; y += 1) {
    for (let x = 1; x < info.width - 1; x += 1) {
      const index = y * info.width + x;
      if (!included.has(index)) continue;
      const dx = luminance(data, (index + 1) * 4) - luminance(data, (index - 1) * 4);
      const dy = luminance(data, (index + info.width) * 4) - luminance(data, (index - info.width) * 4);
      const magnitude = Math.hypot(dx, dy);
      if (magnitude < 8) continue;
      const angle = (Math.atan2(dy, dx) + Math.PI) % Math.PI;
      edges[Math.min(8, Math.floor(angle / Math.PI * 9))]! += magnitude;
    }
  }
  normalize(edges);
  return { color, edges };
}

function rgbDistance(data: Buffer, first: number, second: number): number {
  return [0, 1, 2].reduce((total, channel) => {
    const delta = data[first + channel]! - data[second + channel]!;
    return total + delta * delta;
  }, 0);
}

function rgbToHsv(red: number, green: number, blue: number): [number, number, number] {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const maximum = Math.max(r, g, b);
  const minimum = Math.min(r, g, b);
  const delta = maximum - minimum;
  let hue = 0;
  if (delta && maximum === r) hue = ((g - b) / delta % 6) / 6;
  else if (delta && maximum === g) hue = ((b - r) / delta + 2) / 6;
  else if (delta) hue = ((r - g) / delta + 4) / 6;
  if (hue < 0) hue += 1;
  return [hue, maximum ? delta / maximum : 0, maximum];
}

function luminance(data: Buffer, offset: number): number {
  return data[offset]! * 0.299 + data[offset + 1]! * 0.587 + data[offset + 2]! * 0.114;
}

function normalize(values: number[]): void {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!total) return;
  for (let index = 0; index < values.length; index += 1) values[index] = values[index]! / total;
}

function averageFeatures(features: Feature[]): Feature {
  const average = (field: keyof Feature) => features[0]![field].map((_, index) =>
    features.reduce((total, feature) => total + feature[field][index]!, 0) / features.length,
  );
  return { color: average("color"), edges: average("edges") };
}

function featureDistance(left: Feature, right: Feature): number {
  return histogramDistance(left.color, right.color) * 0.8 + cosineDistance(left.edges, right.edges) * 0.2;
}

function histogramDistance(left: number[], right: number[]): number {
  return Math.sqrt(Math.max(0, 1 - left.reduce((sum, value, index) => sum + Math.sqrt(value * right[index]!), 0)));
}

function cosineDistance(left: number[], right: number[]): number {
  const dot = left.reduce((sum, value, index) => sum + value * right[index]!, 0);
  const leftLength = Math.hypot(...left);
  const rightLength = Math.hypot(...right);
  return leftLength && rightLength ? 1 - dot / (leftLength * rightLength) : 1;
}

function unsupported(now: Date, reason: string, colorAxisCode?: string): MediaColorClassificationResult {
  return {
    assignments: new Map(),
    classification: {
      version: MEDIA_COLOR_CLASSIFIER_VERSION,
      status: "unsupported",
      ...(colorAxisCode ? { colorAxisCode } : {}),
      completedAt: now.toISOString(),
      reason,
    },
  };
}
