import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import sharp from "sharp";
import { productMediaDir } from "@commerce/service-runtime";
import type { CollectedProduct } from "./collection-service-import.js";
import { isColorAxis, type MediaColorClassificationResult } from "./media-color-classifier.js";

type CollectedResource = CollectedProduct["resources"][number];

/** 生成图修订版本：方块图/色块图的选图口径或生成方式变化时递增。 */
export const GENERATED_SKC_MEDIA_VERSION = 1;

/** 方块图（SHEIN 方形图）最长边；来源更小时保持原边长，不放大。 */
const SQUARE_MAX_EDGE = 1200;
/** 色块图边长：SHEIN 色块图上传位使用的方图尺寸。 */
const SWATCH_EDGE = 80;
/** 色块取色的采样边长。 */
const PALETTE_SAMPLE_EDGE = 64;
/** 与四角背景色的最小平方距离；低于它的像素按背景剔除。 */
const BACKGROUND_DISTANCE = 400;

export type GeneratedSkcImage = {
  /** 生成图片的绝对路径，草稿和店铺上传直接引用它。 */
  assetRef: string;
  width: number;
  height: number;
  /** 生成这张图采用的来源资源，便于追溯。 */
  sourceResourceId: string;
  /** 仅色块图携带：提取到的主体颜色。 */
  color?: string;
};

export type GeneratedSkcColorMedia = {
  colorValueId: string;
  square?: GeneratedSkcImage;
  swatch?: GeneratedSkcImage;
};

export type GeneratedSkcMedia = {
  version: number;
  generatedAt: string;
  colors: GeneratedSkcColorMedia[];
};

/** 一个来源商品的生成图目录；删除平台商品时按同一路径清理。 */
export function generatedSkcMediaDirectory(dataDir: string, sourceProductId: string): string {
  return join(productMediaDir(dataDir, "publishing"), "generated-media", safeSegment(sourceProductId));
}

/**
 * 按 SKC 生成方块图和色块图。
 * 只处理分类结果里已经有图片来源的颜色；读不出图片或没有可用来源的颜色直接跳过，
 * 交给店铺上传沿用它原有的图片兜底，不生成占位图。
 */
export async function generateSkcMedia(
  product: CollectedProduct,
  result: MediaColorClassificationResult,
  dataDir: string,
  now: Date,
): Promise<GeneratedSkcMedia | undefined> {
  try {
    return await buildSkcMedia(product, result, dataDir, now);
  } catch {
    // 生成图只是发布辅助产物：写文件失败不能让认领或视觉精修整体失败，
    // 也不写入任何指向坏文件的路径，店铺上传会退回原有的图片兜底。
    return undefined;
  }
}

async function buildSkcMedia(
  product: CollectedProduct,
  result: MediaColorClassificationResult,
  dataDir: string,
  now: Date,
): Promise<GeneratedSkcMedia | undefined> {
  const colorAxis = product.variants.axes.find(isColorAxis);
  if (!colorAxis) return undefined;
  const imagesByColor = colorImages(product, result);
  const directory = generatedSkcMediaDirectory(dataDir, product.sourceProductId);
  mkdirSync(directory, { recursive: true });
  const colors: GeneratedSkcColorMedia[] = [];
  for (const value of colorAxis.values) {
    const images = imagesByColor.get(value.valueId);
    if (!images?.length) continue;
    const square = await writeSquareImage(images, result, directory, value.valueId);
    const swatch = await writeSwatchImage(images, directory, value.valueId);
    if (!square && !swatch) continue;
    colors.push({
      colorValueId: value.valueId,
      ...(square ? { square } : {}),
      ...(swatch ? { swatch } : {}),
    });
  }
  if (colors.length) pruneStaleFiles(directory, colors);
  // 有颜色轴就记录一次生成结果（即使一张都没生成）：调用方据此知道已经跑过生成，
  // 不会因为读不到图片而在每次启动重复排队同一个商品。没有产出时不动已有文件。
  return {
    version: GENERATED_SKC_MEDIA_VERSION,
    generatedAt: now.toISOString(),
    colors,
  };
}

/**
 * 每个颜色的候选图片：分类结果归属该颜色的图片，加上来源里带该颜色 SKC 的主规格图。
 * 保持来源顺序，后续选图只在这个集合内排序。
 */
function colorImages(
  product: CollectedProduct,
  result: MediaColorClassificationResult,
): Map<string, CollectedResource[]> {
  const imagesByColor = new Map<string, CollectedResource[]>();
  const seenByColor = new Map<string, Set<string>>();
  const add = (colorValueId: string, resource: CollectedResource) => {
    const seen = seenByColor.get(colorValueId) ?? new Set<string>();
    if (seen.has(resource.resourceId)) return;
    seen.add(resource.resourceId);
    seenByColor.set(colorValueId, seen);
    imagesByColor.set(colorValueId, [...(imagesByColor.get(colorValueId) ?? []), resource]);
  };
  for (const resource of product.resources) {
    if (resource.kind !== "image") continue;
    const colorValueId = result.assignments.get(resource.resourceId)
      ?? (resource.role === "sku" ? resource.skcId ?? undefined : undefined);
    if (colorValueId) add(colorValueId, resource);
  }
  return imagesByColor;
}

/** 方块图优先穿戴场景，其次商品主图，最后才用细节图或主规格图。 */
function squareSourceOrder(
  images: CollectedResource[],
  result: MediaColorClassificationResult,
): CollectedResource[] {
  const rank = (resource: CollectedResource): number => {
    if (result.scenes?.get(resource.resourceId) === "worn") return 0;
    if (resource.role === "main") return 1;
    if (resource.role === "gallery") return 2;
    if (resource.role === "detail") return 3;
    if (resource.role === "sku") return 4;
    return 5;
  };
  // 稳定排序：同档次内保持来源顺序，结果可复现。
  return [...images].sort((left, right) => rank(left) - rank(right));
}

/** 色块图取色的主图：来源主规格图优先，其次商品主图。 */
function swatchSourceOrder(images: CollectedResource[]): CollectedResource[] {
  const rank = (resource: CollectedResource): number => {
    if (resource.role === "sku") return 0;
    if (resource.role === "main") return 1;
    return 2;
  };
  return [...images].sort((left, right) => rank(left) - rank(right));
}

async function writeSquareImage(
  images: CollectedResource[],
  result: MediaColorClassificationResult,
  directory: string,
  colorValueId: string,
): Promise<GeneratedSkcImage | undefined> {
  const path = join(directory, `${safeSegment(colorValueId)}-square.jpg`);
  for (const resource of squareSourceOrder(images, result)) {
    try {
      const { width, height } = orientedSize(await sharp(resource.localPath).metadata());
      const edge = Math.min(width, height, SQUARE_MAX_EDGE);
      if (!edge) continue;
      const data = await sharp(resource.localPath)
        .rotate()
        .resize({ width: edge, height: edge, fit: "cover", position: "center" })
        .jpeg({ quality: 90 })
        .toBuffer();
      writeAtomic(path, data);
      return { assetRef: path, width: edge, height: edge, sourceResourceId: resource.resourceId };
    } catch {
      // 单张来源图不可读时换下一张候选，不因为一张坏图放弃整个方块图。
    }
  }
  return undefined;
}

async function writeSwatchImage(
  images: CollectedResource[],
  directory: string,
  colorValueId: string,
): Promise<GeneratedSkcImage | undefined> {
  const path = join(directory, `${safeSegment(colorValueId)}-swatch.png`);
  for (const resource of swatchSourceOrder(images)) {
    try {
      const color = await paletteColor(resource.localPath);
      const data = color
        ? await sharp({ create: { width: SWATCH_EDGE, height: SWATCH_EDGE, channels: 3, background: color } })
          .png()
          .toBuffer()
        // 取不到主体颜色时退回把 SKC 主图缩成同尺寸方图，仍然满足色块图的尺寸约束。
        : await sharp(resource.localPath)
          .rotate()
          .resize({ width: SWATCH_EDGE, height: SWATCH_EDGE, fit: "cover", position: "center" })
          .png()
          .toBuffer();
      writeAtomic(path, data);
      return {
        assetRef: path,
        width: SWATCH_EDGE,
        height: SWATCH_EDGE,
        sourceResourceId: resource.resourceId,
        ...(color ? { color } : {}),
      };
    } catch {
      // 单张来源图不可读时换下一张候选。
    }
  }
  return undefined;
}

/**
 * 提取商品主体颜色：先剔除与四角背景色接近的像素，再在粗分色箱里选像素最多的颜色，
 * 并用箱内像素均值细化。背景占比过高导致没有主体像素时退回全图像素。
 */
async function paletteColor(path: string): Promise<string | undefined> {
  const { data, info } = await sharp(path)
    .rotate()
    .resize(PALETTE_SAMPLE_EDGE, PALETTE_SAMPLE_EDGE, { fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const corners = [
    0,
    (info.width - 1) * 4,
    (info.height - 1) * info.width * 4,
    (info.width * info.height - 1) * 4,
  ];
  const subject = new Map<number, Bin>();
  const all = new Map<number, Bin>();
  for (let index = 0; index < info.width * info.height; index += 1) {
    const offset = index * 4;
    if ((data[offset + 3] ?? 0) < 128) continue;
    addToBin(all, data[offset]!, data[offset + 1]!, data[offset + 2]!);
    const background = Math.min(...corners.map((corner) => rgbDistance(data, offset, corner)));
    if (background < BACKGROUND_DISTANCE) continue;
    addToBin(subject, data[offset]!, data[offset + 1]!, data[offset + 2]!);
  }
  const bin = dominantBin(subject) ?? dominantBin(all);
  return bin ? binHex(bin) : undefined;
}

type Bin = { count: number; red: number; green: number; blue: number };

function addToBin(bins: Map<number, Bin>, red: number, green: number, blue: number): void {
  const key = (red >> 5) * 64 + (green >> 5) * 8 + (blue >> 5);
  const bin = bins.get(key) ?? { count: 0, red: 0, green: 0, blue: 0 };
  bin.count += 1;
  bin.red += red;
  bin.green += green;
  bin.blue += blue;
  bins.set(key, bin);
}

function dominantBin(bins: Map<number, Bin>): Bin | undefined {
  let best: Bin | undefined;
  for (const bin of bins.values()) if (!best || bin.count > best.count) best = bin;
  return best;
}

function binHex(bin: Bin): string {
  const channel = (value: number) => Math.min(255, Math.max(0, Math.round(value / bin.count)));
  return `#${[channel(bin.red), channel(bin.green), channel(bin.blue)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

function rgbDistance(data: Buffer, first: number, second: number): number {
  return [0, 1, 2].reduce((total, channel) => {
    const delta = data[first + channel]! - data[second + channel]!;
    return total + delta * delta;
  }, 0);
}

/** 按 EXIF 方向换算真实宽高，避免旋转后裁出非方形。 */
function orientedSize(metadata: {
  width?: number | undefined;
  height?: number | undefined;
  orientation?: number | undefined;
}): {
  width: number;
  height: number;
} {
  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  return (metadata.orientation ?? 1) >= 5 ? { width: height, height: width } : { width, height };
}

function writeAtomic(path: string, data: Buffer): void {
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, data);
  renameSync(temporary, path);
}

/** 颜色值变化后清掉旧文件，避免生成目录留下失效图片。 */
function pruneStaleFiles(directory: string, colors: GeneratedSkcColorMedia[]): void {
  const expected = new Set(colors.flatMap((color) => [color.square?.assetRef, color.swatch?.assetRef])
    .flatMap((assetRef) => (assetRef ? [basename(assetRef)] : [])));
  for (const entry of readdirSync(directory)) {
    if (!expected.has(entry)) rmSync(join(directory, entry), { force: true });
  }
}

/** 生成目录下的稳定文件名：归一化后的值，归一化丢信息时带短哈希避免碰撞。 */
function safeSegment(value: string): string {
  const normalized = value.trim().replaceAll(/[^a-zA-Z0-9._-]+/g, "-").replaceAll(/^-+|-+$/g, "").slice(0, 64);
  if (normalized && normalized === value) return normalized;
  const suffix = createHash("sha256").update(value).digest("hex").slice(0, 6);
  return normalized ? `${normalized}-${suffix}` : suffix;
}
