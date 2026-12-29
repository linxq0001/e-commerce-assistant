import sharp from "sharp";
import type { CollectedProduct } from "./collection-service-import.js";
import { isColorAxis, type MediaColorClassificationResult } from "./media-color-classifier.js";
import type { PlatformProductMedia } from "./platform-products.js";
import { isGalleryMediaRole } from "./publishing-draft-readiness.js";

type CollectedResource = CollectedProduct["resources"][number];

/** 64 位 dHash 汉明距离阈值（<= 6，相似度 >= 90.6% 判定为同一张图的不同尺寸/压缩版本）。 */
export const DEFAULT_DHASH_DUPLICATE_THRESHOLD = 6;

const DEFAULT_MAX_COLOR_MEDIA = 11;
const SINGLE_IMAGE_PAD_TARGET = 3;

type IndexedResource = {
  resource: CollectedResource;
  colorValueId?: string | undefined;
  sourceIndex: number;
  sourceResourceIdOverride?: string | undefined;
};

/**
 * 计算两个 64 位十六进制 dHash 的汉明距离（0..64）。
 */
export function hammingDistanceHex64(a: string, b: string): number {
  if (!/^[0-9a-f]{16}$/i.test(a) || !/^[0-9a-f]{16}$/i.test(b)) {
    return Number.POSITIVE_INFINITY;
  }
  let diff = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (diff > 0n) {
    diff &= diff - 1n;
    count += 1;
  }
  return count;
}

/**
 * 使用 sharp 将图片转为 9×8 灰度图，计算 64 位水平梯度 dHash（16 位十六进制）。
 * 文件不可读或解码失败时返回 null，不阻断流程。
 */
export async function computeImageDHash(localPath: string): Promise<string | null> {
  try {
    const { data, info } = await sharp(localPath)
      .rotate()
      .grayscale()
      .resize(9, 8, { fit: "fill" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.width !== 9 || info.height !== 8 || data.length < 72) return null;
    const channels = Math.max(1, info.channels);
    let bits = 0n;
    for (let row = 0; row < 8; row += 1) {
      for (let col = 0; col < 8; col += 1) {
        const left = data[(row * 9 + col) * channels] ?? 0;
        const right = data[(row * 9 + col + 1) * channels] ?? 0;
        bits = (bits << 1n) | (left > right ? 1n : 0n);
      }
    }
    return bits.toString(16).padStart(16, "0");
  } catch {
    return null;
  }
}

/**
 * 当某颜色全部图片均被文字规则剔除时，挑选 1 张兜底原图（优先 SKU > main > gallery > detail）。
 */
export function resolveFallbackResourceForColor(
  product: CollectedProduct,
  result: MediaColorClassificationResult,
  colorValueId: string,
): CollectedResource | undefined {
  const excluded = result.excludedTextResourceIds;
  if (!excluded?.size) return undefined;
  let best: { resource: CollectedResource; sourceIndex: number } | undefined;
  for (let index = 0; index < product.resources.length; index += 1) {
    const resource = product.resources[index]!;
    if (resource.kind !== "image" || !excluded.has(resource.resourceId)) continue;
    const fallbackColor = result.excludedTextFallbackColors?.get(resource.resourceId)
      ?? (resource.role === "sku" && resource.skcId ? resource.skcId : undefined);
    if (fallbackColor !== colorValueId) continue;
    const candidate = { resource, sourceIndex: index };
    if (!best || compareFallbackCandidates(candidate, best) < 0) {
      best = candidate;
    }
  }
  return best?.resource;
}

export async function resolveClassifiedMedia(
  product: CollectedProduct,
  result: MediaColorClassificationResult,
  options: {
    maxColorMedia?: number;
    dHashThreshold?: number;
    padSingleColorMediaTo?: number;
    computeDHash?: (localPath: string) => Promise<string | null>;
  } = {},
): Promise<PlatformProductMedia[]> {
  const maxColorMedia = options.maxColorMedia ?? DEFAULT_MAX_COLOR_MEDIA;
  const dHashThreshold = options.dHashThreshold ?? DEFAULT_DHASH_DUPLICATE_THRESHOLD;
  const padSingleColorMediaTo = options.padSingleColorMediaTo ?? SINGLE_IMAGE_PAD_TARGET;
  const computeDHash = options.computeDHash ?? computeImageDHash;
  const excluded = result.excludedTextResourceIds;
  const buckets = new Map<string, IndexedResource[]>();
  const resourceIndex = new Map<string, number>();

  for (let index = 0; index < product.resources.length; index += 1) {
    const resource = product.resources[index]!;
    resourceIndex.set(resource.resourceId, index);
    if (resource.kind !== "image") continue;
    if (excluded?.has(resource.resourceId)) continue;
    const colorValueId = result.assignments.get(resource.resourceId)
      ?? (resource.role === "sku" && resource.skcId ? resource.skcId : undefined);
    const bucketKey = colorValueId ?? "";
    const list = buckets.get(bucketKey) ?? [];
    list.push({ resource, colorValueId, sourceIndex: index });
    buckets.set(bucketKey, list);
  }

  // 某个颜色如果被文字规则剔光了，兜底保留 1 张该颜色的原图避免空图。
  const colorAxis = product.variants.axes.find(isColorAxis);
  for (const value of colorAxis?.values ?? []) {
    const existing = buckets.get(value.valueId) ?? [];
    if (existing.some((item) => isGalleryMediaRole(item.resource.role))) continue;
    const fallback = resolveFallbackResourceForColor(product, result, value.valueId);
    if (!fallback) continue;
    existing.push({
      resource: fallback,
      colorValueId: value.valueId,
      sourceIndex: resourceIndex.get(fallback.resourceId) ?? product.resources.length,
    });
    buckets.set(value.valueId, existing);
  }

  const survivors: IndexedResource[] = [];
  for (const [bucketKey, items] of buckets.entries()) {
    const exactDeduped = dedupeBySha256(items);
    const galleryItems = exactDeduped.filter((item) => isGalleryMediaRole(item.resource.role));
    const nonGalleryItems = exactDeduped.filter((item) => !isGalleryMediaRole(item.resource.role));
    let selectedGallery = galleryItems;
    if (galleryItems.length > maxColorMedia) {
      const visualDeduped = await dedupeByDHash(galleryItems, dHashThreshold, computeDHash);
      selectedGallery = visualDeduped.slice(0, maxColorMedia);
    }
    if (bucketKey !== "" && selectedGallery.length === 1) {
      const targetCount = Math.min(padSingleColorMediaTo, maxColorMedia);
      const only = selectedGallery[0]!;
      const padded = [only];
      for (let copy = 2; copy <= targetCount; copy += 1) {
        padded.push({
          ...only,
          sourceResourceIdOverride: `${only.resource.resourceId}:pad-${copy}`,
        });
      }
      selectedGallery = padded;
    }
    survivors.push(...selectedGallery, ...nonGalleryItems);
  }

  survivors.sort((left, right) => left.sourceIndex - right.sourceIndex);
  return survivors.map(({ resource, colorValueId, sourceResourceIdOverride }) => ({
    assetRef: resource.localPath,
    sourceAssetRef: resource.resourceRef,
    sourceResourceId: sourceResourceIdOverride ?? resource.resourceId,
    sourceRole: resource.role,
    width: resource.width ?? 0,
    height: resource.height ?? 0,
    ...(colorValueId ? { colorValueId } : {}),
  }));
}

function dedupeBySha256(items: IndexedResource[]): IndexedResource[] {
  const byHash = new Map<string, IndexedResource[]>();
  const singletons: IndexedResource[] = [];
  for (const item of items) {
    const hashKey = item.resource.sha256?.trim().toLowerCase();
    if (!hashKey) {
      singletons.push(item);
      continue;
    }
    const group = byHash.get(hashKey) ?? [];
    group.push(item);
    byHash.set(hashKey, group);
  }
  const winners: IndexedResource[] = [...singletons];
  for (const group of byHash.values()) {
    const earliestIndex = Math.min(...group.map((item) => item.sourceIndex));
    const winner = [...group].sort(compareExactDuplicateCandidates)[0]!;
    winners.push({ ...winner, sourceIndex: earliestIndex });
  }
  winners.sort((left, right) => left.sourceIndex - right.sourceIndex);
  return winners;
}

async function dedupeByDHash(
  items: IndexedResource[],
  threshold: number,
  computeDHash: (localPath: string) => Promise<string | null>,
): Promise<IndexedResource[]> {
  const hashes = await Promise.all(items.map((item) => computeDHash(item.resource.localPath)));
  const parent = items.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    let current = index;
    while (parent[current] !== root) {
      const next = parent[current]!;
      parent[current] = root;
      current = next;
    }
    return root;
  };
  const union = (left: number, right: number) => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
  };

  for (let i = 0; i < items.length; i += 1) {
    const leftHash = hashes[i];
    if (!leftHash) continue;
    for (let j = i + 1; j < items.length; j += 1) {
      const rightHash = hashes[j];
      if (!rightHash) continue;
      if (hammingDistanceHex64(leftHash, rightHash) <= threshold) {
        union(i, j);
      }
    }
  }

  const clusters = new Map<number, IndexedResource[]>();
  for (let i = 0; i < items.length; i += 1) {
    const root = find(i);
    const group = clusters.get(root) ?? [];
    group.push(items[i]!);
    clusters.set(root, group);
  }

  const winners: IndexedResource[] = [];
  for (const group of clusters.values()) {
    const earliestIndex = Math.min(...group.map((item) => item.sourceIndex));
    const winner = [...group].sort(compareVisualDuplicateCandidates)[0]!;
    winners.push({ ...winner, sourceIndex: earliestIndex });
  }
  winners.sort((left, right) => left.sourceIndex - right.sourceIndex);
  return winners;
}

function pixelArea(resource: CollectedResource): number {
  return (resource.width ?? 0) * (resource.height ?? 0);
}

function galleryRoleRank(role: CollectedResource["role"]): number {
  if (role === "main") return 0;
  if (role === "gallery") return 1;
  if (role === "detail") return 2;
  if (role === null) return 3;
  if (role === "sku") return 4;
  return 5;
}

function fallbackRoleRank(role: CollectedResource["role"]): number {
  if (role === "sku") return 0;
  if (role === "main") return 1;
  if (role === "gallery") return 2;
  if (role === "detail") return 3;
  return 4;
}

function compareExactDuplicateCandidates(left: IndexedResource, right: IndexedResource): number {
  return galleryRoleRank(left.resource.role) - galleryRoleRank(right.resource.role)
    || left.sourceIndex - right.sourceIndex;
}

function compareVisualDuplicateCandidates(left: IndexedResource, right: IndexedResource): number {
  return pixelArea(right.resource) - pixelArea(left.resource)
    || galleryRoleRank(left.resource.role) - galleryRoleRank(right.resource.role)
    || left.sourceIndex - right.sourceIndex;
}

function compareFallbackCandidates(
  left: { resource: CollectedResource; sourceIndex: number },
  right: { resource: CollectedResource; sourceIndex: number },
): number {
  return fallbackRoleRank(left.resource.role) - fallbackRoleRank(right.resource.role)
    || pixelArea(right.resource) - pixelArea(left.resource)
    || left.sourceIndex - right.sourceIndex;
}
