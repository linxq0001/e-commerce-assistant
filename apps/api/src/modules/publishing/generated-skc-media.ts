import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import sharp from "sharp";
import { productMediaDir } from "../collection/media-helpers.js";
import type { CollectedProduct } from "./collection-service-import.js";
import { isColorAxis, type MediaColorClassificationResult } from "./media-color-classifier.js";
import { resolveFallbackResourceForColor } from "./media-image-dedup.js";

type CollectedResource = CollectedProduct["resources"][number];

/** 生成图修订版本：方块图/色块图的选图口径或生成方式变化时递增。 */
export const GENERATED_SKC_MEDIA_VERSION = 2;

/** 方块图（SHEIN 方形图）最长边；来源更小时保持原边长，不放大。 */
const SQUARE_MAX_EDGE = 1200;
/** 色块图边长：SHEIN 色块图上传位使用的方图尺寸。 */
const SWATCH_EDGE = 80;
/** 色块取色的采样边长。 */
const PALETTE_SAMPLE_EDGE = 64;
/** 与边缘背景色的最小平方距离；低于它的像素按背景剔除。 */
const BACKGROUND_DISTANCE = 625;
/** 同色系命名兜底色：仅在无法从任何原图读取像素时不使用；有图时优先实采。 */
const MAX_SWATCH_SOURCE_CANDIDATES = 4;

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
  previous?: GeneratedSkcMedia,
): Promise<GeneratedSkcMedia | undefined> {
  try {
    return await buildSkcMedia(product, result, dataDir, now, previous);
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
  previous?: GeneratedSkcMedia,
): Promise<GeneratedSkcMedia | undefined> {
  const colorAxis = product.variants.axes.find(isColorAxis);
  if (!colorAxis) return undefined;
  const imagesByColor = colorImages(product, result);
  const directory = generatedSkcMediaDirectory(dataDir, product.sourceProductId);
  mkdirSync(directory, { recursive: true });
  const colors: GeneratedSkcColorMedia[] = [];
  for (const value of colorAxis.values) {
    const images = imagesByColor.get(value.valueId) ?? [];
    const saved = previous?.colors.find((entry) => entry.colorValueId === value.valueId);
    const square = saved?.square?.sourceResourceId?.startsWith("ai-gen:")
      ? saved.square : await writeSquareImage(images, result, directory, value.valueId);
    const swatch = saved?.swatch?.sourceResourceId === "manual:swatch"
      ? saved.swatch : await writeSwatchImage(images, result, directory, value.valueId, value.label);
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
    if (result.excludedTextResourceIds?.has(resource.resourceId)) continue;
    const colorValueId = result.assignments.get(resource.resourceId)
      ?? (resource.role === "sku" ? resource.skcId ?? undefined : undefined);
    if (colorValueId) add(colorValueId, resource);
  }
  const colorAxis = product.variants.axes.find(isColorAxis);
  for (const value of colorAxis?.values ?? []) {
    if ((imagesByColor.get(value.valueId)?.length ?? 0) > 0) continue;
    const fallback = resolveFallbackResourceForColor(product, result, value.valueId);
    if (fallback) add(value.valueId, fallback);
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

/** 色块图取色的候选图排序：优先非模特穿戴图，再按主规格图 > 商品主图 > 橱窗图 > 细节图排序。 */
function swatchSourceOrder(
  images: CollectedResource[],
  result?: MediaColorClassificationResult,
): CollectedResource[] {
  const rank = (resource: CollectedResource): number => {
    const wornPenalty = result?.scenes?.get(resource.resourceId) === "worn" ? 10 : 0;
    if (resource.role === "sku") return wornPenalty + 0;
    if (resource.role === "main") return wornPenalty + 1;
    if (resource.role === "gallery") return wornPenalty + 2;
    return wornPenalty + 3;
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

export async function writeSquareImageFromBytes(
  directory: string,
  colorValueId: string,
  sourceBytes: Uint8Array,
  fileName?: string,
): Promise<{ path: string; bytes: Uint8Array }> {
  const safeName = fileName && !fileName.includes("/") && !fileName.includes("\\")
    && fileName !== "." && fileName !== ".." && /^[a-zA-Z0-9._-]+$/.test(fileName)
    ? fileName
    : `${safeSegment(colorValueId)}-square.jpg`;
  const { width, height } = orientedSize(await sharp(sourceBytes).metadata());
  const edge = Math.min(width, height, SQUARE_MAX_EDGE);
  if (!edge) {
    throw new Error("Source image has invalid dimensions.");
  }
  mkdirSync(directory, { recursive: true });
  const data = await sharp(sourceBytes)
    .rotate()
    .resize({ width: edge, height: edge, fit: "cover", position: "center" })
    .jpeg({ quality: 90 })
    .toBuffer();
  const path = join(directory, safeName);
  writeAtomic(path, data);
  return { path, bytes: new Uint8Array(data) };
}

export async function writeSolidSwatchImage(
  directory: string,
  colorValueId: string,
  color: string,
  sourceResourceId = "manual:swatch",
): Promise<GeneratedSkcImage> {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${safeSegment(colorValueId)}-swatch.png`);
  const data = await sharp({ create: { width: SWATCH_EDGE, height: SWATCH_EDGE, channels: 3, background: color } })
    .png()
    .toBuffer();
  writeAtomic(path, data);
  return {
    assetRef: path,
    width: SWATCH_EDGE,
    height: SWATCH_EDGE,
    sourceResourceId,
    color,
  };
}

export async function extractSwatchesForProduct(
  product: CollectedProduct,
  result: MediaColorClassificationResult,
  dataDir: string,
): Promise<Map<string, GeneratedSkcImage>> {
  const colorAxis = product.variants.axes.find(isColorAxis);
  const swatches = new Map<string, GeneratedSkcImage>();
  if (!colorAxis) return swatches;
  const imagesByColor = colorImages(product, result);
  const directory = generatedSkcMediaDirectory(dataDir, product.sourceProductId);
  mkdirSync(directory, { recursive: true });
  for (const value of colorAxis.values) {
    const images = imagesByColor.get(value.valueId);
    if (!images?.length) continue;
    const swatch = await writeSwatchImage(images, result, directory, value.valueId, value.label);
    if (swatch) swatches.set(value.valueId, swatch);
  }
  return swatches;
}

async function writeSwatchImage(
  images: CollectedResource[],
  result: MediaColorClassificationResult,
  directory: string,
  colorValueId: string,
  colorLabel?: string,
): Promise<GeneratedSkcImage | undefined> {
  const ordered = swatchSourceOrder(images, result);
  const candidates = ordered.slice(0, MAX_SWATCH_SOURCE_CANDIDATES);
  const picked = await pickBestSwatchColor(candidates, colorLabel);
  if (picked) {
    return await writeSolidSwatchImage(directory, colorValueId, picked.color, picked.resource.resourceId);
  }
  const path = join(directory, `${safeSegment(colorValueId)}-swatch.png`);
  for (const resource of ordered) {
    try {
      const data = await sharp(resource.localPath)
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
      };
    } catch {
      // 单张来源图不可读时换下一张候选。
    }
  }
  return undefined;
}

type ColorGuide = (red: number, green: number, blue: number) => number;

async function pickBestSwatchColor(
  candidates: CollectedResource[],
  colorLabel?: string,
): Promise<{ resource: CollectedResource; color: string } | undefined> {
  const guide = colorGuideForLabel(colorLabel);
  let bestMatched: { resource: CollectedResource; color: string; score: number } | undefined;
  let firstUnmatched: { resource: CollectedResource; color: string } | undefined;

  for (const resource of candidates) {
    try {
      const sample = await sampleImagePalette(resource.localPath, guide);
      if (!sample) continue;
      if (!firstUnmatched) firstUnmatched = { resource, color: sample.fallbackColor };
      if (sample.matched) {
        if (!bestMatched || sample.matched.score > bestMatched.score) {
          bestMatched = { resource, color: sample.matched.color, score: sample.matched.score };
        }
        // 首选图本身已有充分匹配的同色主体像素，就不必被后面细节图抢走。
        if (sample.matched.confident) break;
      }
    } catch {
      // 单张来源图不可读时换下一张候选。
    }
  }
  if (bestMatched) return { resource: bestMatched.resource, color: bestMatched.color };
  return firstUnmatched;
}

/**
 * 提取商品主体颜色：结合边缘背景剔除、中心权重与颜色名语义范围筛选，
 * 避免人物皮肤、牛仔裤、墙面或地板主导色块结果。
 */
async function sampleImagePalette(
  path: string,
  guide?: ColorGuide,
): Promise<{
  fallbackColor: string;
  matched?: { color: string; score: number; confident: boolean };
} | undefined> {
  const { data, info } = await sharp(path)
    .rotate()
    .resize(PALETTE_SAMPLE_EDGE, PALETTE_SAMPLE_EDGE, { fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const borderSamples = sampleBorderOffsets(info.width, info.height);
  const subject = new Map<number, Bin>();
  const all = new Map<number, Bin>();
  let totalWeight = 0;

  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const offset = (y * info.width + x) * 4;
      if ((data[offset + 3] ?? 0) < 128) continue;
      const weight = centerWeight(x, y, info.width, info.height);
      totalWeight += weight;
      const red = data[offset]!;
      const green = data[offset + 1]!;
      const blue = data[offset + 2]!;
      addToBin(all, red, green, blue, weight);
      const background = Math.min(...borderSamples.map((borderOffset) => rgbDistance(data, offset, borderOffset)));
      if (background < BACKGROUND_DISTANCE) continue;
      addToBin(subject, red, green, blue, weight);
    }
  }

  const fallbackBin = dominantWeightedBin(subject) ?? dominantWeightedBin(all);
  if (!fallbackBin) return undefined;
  const fallbackColor = binHex(fallbackBin);
  if (!guide) return { fallbackColor };

  const matched = pickGuidedBin(subject, guide, totalWeight)
    ?? pickGuidedBin(all, guide, totalWeight);
  return {
    fallbackColor,
    ...(matched ? { matched } : {}),
  };
}

type Bin = { count: number; weight: number; red: number; green: number; blue: number };

function addToBin(bins: Map<number, Bin>, red: number, green: number, blue: number, weight: number): void {
  const key = (red >> 4) * 256 + (green >> 4) * 16 + (blue >> 4);
  const bin = bins.get(key) ?? { count: 0, weight: 0, red: 0, green: 0, blue: 0 };
  bin.count += 1;
  bin.weight += weight;
  bin.red += red * weight;
  bin.green += green * weight;
  bin.blue += blue * weight;
  bins.set(key, bin);
}

function dominantWeightedBin(bins: Map<number, Bin>): Bin | undefined {
  let best: Bin | undefined;
  for (const bin of bins.values()) if (!best || bin.weight > best.weight) best = bin;
  return best;
}

function pickGuidedBin(
  bins: Map<number, Bin>,
  guide: ColorGuide,
  totalWeight: number,
): { color: string; score: number; confident: boolean } | undefined {
  let bestBin: Bin | undefined;
  let bestScore = 0;
  let matchedWeight = 0;
  for (const bin of bins.values()) {
    if (bin.count < 2 && bins.size > 4) continue;
    const avgRed = bin.red / bin.weight;
    const avgGreen = bin.green / bin.weight;
    const avgBlue = bin.blue / bin.weight;
    const fit = guide(avgRed, avgGreen, avgBlue);
    if (fit <= 0) continue;
    matchedWeight += bin.weight;
    const score = bin.weight * fit;
    if (score > bestScore) {
      bestScore = score;
      bestBin = bin;
    }
  }
  if (!bestBin) return undefined;
  return {
    color: binHex(bestBin),
    score: bestScore / Math.max(1, totalWeight),
    confident: matchedWeight / Math.max(1, totalWeight) >= 0.03,
  };
}

function binHex(bin: Bin): string {
  const channel = (value: number) => Math.min(255, Math.max(0, Math.round(value / bin.weight)));
  return `#${[channel(bin.red), channel(bin.green), channel(bin.blue)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

function sampleBorderOffsets(width: number, height: number): number[] {
  const offsets = new Set<number>();
  const stepX = Math.max(1, Math.floor(width / 4));
  const stepY = Math.max(1, Math.floor(height / 4));
  for (let x = 0; x < width; x += stepX) {
    offsets.add(x * 4);
    offsets.add(((height - 1) * width + x) * 4);
  }
  for (let y = 0; y < height; y += stepY) {
    offsets.add(y * width * 4);
    offsets.add((y * width + width - 1) * 4);
  }
  offsets.add(((height - 1) * width + width - 1) * 4);
  return [...offsets];
}

function centerWeight(x: number, y: number, width: number, height: number): number {
  const nx = width <= 1 ? 0 : Math.abs(x / (width - 1) - 0.5) * 2;
  const ny = height <= 1 ? 0 : Math.abs(y / (height - 1) - 0.5) * 2;
  const radial = Math.max(nx, ny);
  if (radial <= 0.65) return 2.5;
  if (radial <= 0.85) return 1.2;
  return 0.4;
}

function rgbToHsv(red: number, green: number, blue: number): [number, number, number] {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let hue = 0;
  if (delta > 0) {
    if (max === r) hue = (((g - b) / delta) % 6) * 60;
    else if (max === g) hue = ((b - r) / delta + 2) * 60;
    else hue = ((r - g) / delta + 4) * 60;
    if (hue < 0) hue += 360;
  }
  return [hue, max === 0 ? 0 : delta / max, max];
}

function hueInRange(hue: number, minHue: number, maxHue: number): boolean {
  return minHue <= maxHue
    ? hue >= minHue && hue <= maxHue
    : hue >= minHue || hue <= maxHue;
}

function colorGuideForLabel(rawLabel?: string): ColorGuide | undefined {
  const normalized = (rawLabel ?? "")
    .replaceAll(/[（(][^）)]*[）)]/g, "")
    .trim()
    .toLowerCase();
  if (!normalized) return undefined;

  if (/(酒红|勃艮第|枣红|车厘子|梅红|暗红|深红|burgundy|wine|maroon|cherry)/.test(normalized)) {
    return (r, g, b) => {
      const [h, s, v] = rgbToHsv(r, g, b);
      if (!hueInRange(h, 325, 18) || s < 0.28 || v < 0.1 || v > 0.65) return 0;
      const centerBonus = Math.max(0.2, 1 - Math.abs(v - 0.36) * 1.8);
      return Math.min(1, s * centerBonus * 1.3);
    };
  }
  if (/(米白|奶白|象牙白|本白|珍珠白|米色|off-?white|cream|ivory)/.test(normalized)) {
    return (r, g, b) => {
      const [h, s, v] = rgbToHsv(r, g, b);
      if (v < 0.68 || s > 0.30) return 0;
      if (s > 0.08 && !hueInRange(h, 15, 65)) return 0;
      return Math.max(0.2, (v - 0.5) * (1 - s * 1.8));
    };
  }
  if (/(黑|玄|obsidian|black)/.test(normalized)) {
    return (r, g, b) => {
      const [, s, v] = rgbToHsv(r, g, b);
      if (v > 0.30 || s > 0.45) return 0;
      return Math.max(0.25, (1 - v / 0.32) * (1 - s * 0.6));
    };
  }
  if (/(白|white)/.test(normalized)) {
    return (r, g, b) => {
      const [, s, v] = rgbToHsv(r, g, b);
      if (v < 0.78 || s > 0.20) return 0;
      return Math.max(0.15, Math.pow((v - 0.65) / 0.35, 2) * (1 - s * 2.2));
    };
  }
  if (/(银|灰|grey|gray|silver)/.test(normalized)) {
    return (r, g, b) => {
      const [, s, v] = rgbToHsv(r, g, b);
      if (s > 0.22 || v < 0.20 || v > 0.85) return 0;
      return Math.max(0.25, 1 - s * 3.5);
    };
  }
  if (/(粉|玫瑰|桃|樱花|pink|rose|blush)/.test(normalized)) {
    return (r, g, b) => {
      const [h, s, v] = rgbToHsv(r, g, b);
      if (!hueInRange(h, 305, 20) || s < 0.12 || v < 0.48) return 0;
      return Math.min(1, s * 1.2 * Math.max(0.3, v));
    };
  }
  if (/(红|red|crimson)/.test(normalized)) {
    return (r, g, b) => {
      const [h, s, v] = rgbToHsv(r, g, b);
      if (!hueInRange(h, 330, 16) || s < 0.35 || v < 0.18) return 0;
      return Math.min(1, s * (0.4 + v * 0.6));
    };
  }
  if (/(杏|肤|裸|燕麦|奶茶|卡其|apricot|beige|khaki|nude|oat)/.test(normalized)) {
    return (r, g, b) => {
      const [h, s, v] = rgbToHsv(r, g, b);
      if (!hueInRange(h, 15, 52) || s < 0.08 || s > 0.55 || v < 0.48) return 0;
      return Math.max(0.25, (1 - Math.abs(s - 0.26) * 2) * v);
    };
  }
  if (/(棕|咖|焦糖|驼|栗|可可|美拉德|巧克力|brown|coffee|camel|tan|chocolate|chestnut)/.test(normalized)) {
    return (r, g, b) => {
      const [h, s, v] = rgbToHsv(r, g, b);
      if (!hueInRange(h, 8, 46) || s < 0.20 || v < 0.12 || v > 0.72) return 0;
      return Math.min(1, s * Math.max(0.25, 1 - Math.abs(v - 0.38)));
    };
  }
  if (/(橙|橘|orange|coral)/.test(normalized)) {
    return (r, g, b) => {
      const [h, s, v] = rgbToHsv(r, g, b);
      if (!hueInRange(h, 10, 38) || s < 0.40 || v < 0.45) return 0;
      return Math.min(1, s * v);
    };
  }
  if (/(黄|金|yellow|gold|mustard)/.test(normalized)) {
    return (r, g, b) => {
      const [h, s, v] = rgbToHsv(r, g, b);
      if (!hueInRange(h, 34, 68) || s < 0.25 || v < 0.35) return 0;
      return Math.min(1, s * v);
    };
  }
  if (/(绿|青|橄榄|薄荷|green|olive|mint)/.test(normalized)) {
    return (r, g, b) => {
      const [h, s, v] = rgbToHsv(r, g, b);
      if (!hueInRange(h, 68, 172) || s < 0.16 || v < 0.12) return 0;
      return Math.min(1, s * (0.4 + v * 0.6));
    };
  }
  if (/(蓝|牛仔|navy|blue|denim)/.test(normalized)) {
    return (r, g, b) => {
      const [h, s, v] = rgbToHsv(r, g, b);
      if (!hueInRange(h, 172, 255) || s < 0.16 || v < 0.12) return 0;
      return Math.min(1, s * (0.4 + v * 0.6));
    };
  }
  if (/(紫|香芋|薰衣草|purple|violet|lavender)/.test(normalized)) {
    return (r, g, b) => {
      const [h, s, v] = rgbToHsv(r, g, b);
      if (!hueInRange(h, 255, 320) || s < 0.16 || v < 0.14) return 0;
      return Math.min(1, s * (0.4 + v * 0.6));
    };
  }
  return undefined;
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
