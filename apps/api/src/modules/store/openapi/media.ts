import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { FirstListingPad, FirstListingTarget } from "@commerce/contracts";
import { StoreRequestError } from "../errors.js";
import { resolveLocalMediaPath } from "../image-cache.js";
import { prepareUploadImage } from "../upload-image.js";
import { asRecord, clean, finiteNumber, type OpenApiTransport } from "./oauth.js";
import type {
  SheinOpenApiStoreCredentials,
  SheinPublicationMediaTask,
  SheinUploadPicImageType,
  SheinUploadPicResult,
  StagedOpenApiPublication,
} from "./types.js";

export interface ParsedVariantValue {
  valueId: string;
  sourceLabel: string;
  platformValueId: string;
  platformValueLabel: string;
  platformValueSource: string;
}

export interface ParsedVariantAxis {
  axisCode: string;
  platformAttributeId: string;
  platformAttributeLabel: string;
  sourceName: string;
  values: ParsedVariantValue[];
}

export interface ParsedPublicationSku {
  storeSku: string;
  priceAmount: number;
  currency: string;
  inventory: number;
  selections: Array<{ axisCode: string; valueId: string }>;
}

export function extractImagePathname(rawUrl: unknown): string {
  const urlText = clean(rawUrl);
  if (!urlText) return "";
  if (urlText.startsWith("/")) return urlText;
  try {
    return new URL(urlText).pathname;
  } catch {
    return "";
  }
}

export function receiptId(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function mediaUploadKey(task: SheinPublicationMediaTask): string {
  const key = `${task.imageType}:${task.assetRef}`;
  return task.sourceResourceId?.startsWith("library:") ? `${key}:${task.sourceResourceId}` : key;
}

function mediaDedupeKey(assetRef: string): string {
  const segment = basename(assetRef.replace(/\\/g, "/"));
  return /^[0-9a-f]{64}\.[a-z0-9]+$/i.test(segment) ? `hash:${segment.toLowerCase()}` : assetRef;
}

function inferImageMimeType(fileName: string): string {
  const ext = extname(fileName).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/jpeg";
}

function isSheinHostedImageUrl(urlText: string): boolean {
  try {
    const host = new URL(urlText).hostname.toLowerCase();
    return (
      host.endsWith(".sheincorp.com")
      || host.endsWith(".ltwebstatic.com")
      || host.endsWith(".shein.com")
    );
  } catch {
    return false;
  }
}

export function parseVariantAxes(content: unknown): {
  colorAxis?: ParsedVariantAxis;
  sizeAxis?: ParsedVariantAxis;
  all: ParsedVariantAxis[];
} {
  const rawAxes = Array.isArray(asRecord(content).variantAxes)
    ? (asRecord(content).variantAxes as unknown[])
    : [];
  const all: ParsedVariantAxis[] = rawAxes
    .map((raw) => {
      const axis = asRecord(raw);
      const rawValues = Array.isArray(axis.values) ? axis.values : [];
      const values: ParsedVariantValue[] = rawValues
        .map((entry) => {
          const val = asRecord(entry);
          return {
            valueId: clean(val.valueId),
            sourceLabel: clean(val.sourceLabel),
            platformValueId: clean(val.platformValueId),
            platformValueLabel: clean(val.platformValueLabel),
            platformValueSource: clean(val.platformValueSource),
          };
        })
        .filter((val) => Boolean(val.valueId));
      return {
        axisCode: clean(axis.axisCode),
        platformAttributeId: clean(axis.platformAttributeId),
        platformAttributeLabel: clean(axis.platformAttributeLabel),
        sourceName: clean(axis.sourceName),
        values,
      };
    })
    .filter((axis) => Boolean(axis.axisCode));

  const colorAxis =
    all.find(
      (axis) => axis.axisCode === "color" || /颜色|color/i.test(axis.platformAttributeLabel || axis.sourceName),
    ) ?? all[0];
  const sizeAxis =
    all.find(
      (axis) =>
        axis !== colorAxis
        && (axis.axisCode === "size" || /尺码|size/i.test(axis.platformAttributeLabel || axis.sourceName)),
    ) ?? all.find((axis) => axis !== colorAxis);
  return { ...(colorAxis ? { colorAxis } : {}), ...(sizeAxis ? { sizeAxis } : {}), all };
}

export function parseEnabledSkus(content: unknown): ParsedPublicationSku[] {
  const record = asRecord(content);
  const defaults = asRecord(record.defaults);
  const defaultCurrency = clean(defaults.currency).toUpperCase() || "USD";
  const rawSkus = Array.isArray(record.skus) ? record.skus : [];
  return rawSkus
    .map(asRecord)
    .filter((sku) => sku.enabled === true)
    .map((sku) => {
      const price = asRecord(sku.price);
      const priceAmount = finiteNumber(price.amount) ?? Number.NaN;
      const currency = clean(price.currency).toUpperCase() || defaultCurrency;
      const inventory = finiteNumber(sku.inventory) ?? Number.NaN;
      const rawSelections = Array.isArray(sku.selections) ? sku.selections : [];
      const selections = rawSelections
        .map(asRecord)
        .map((sel) => ({
          axisCode: clean(sel.axisCode),
          valueId: clean(sel.valueId),
        }))
        .filter((sel) => Boolean(sel.axisCode) && Boolean(sel.valueId));
      return {
        storeSku: clean(sku.storeSku),
        priceAmount,
        currency,
        inventory,
        selections,
      };
    });
}

export function collectPublicationMediaTasks(content: unknown): SheinPublicationMediaTask[] {
  const record = asRecord(content);
  const rawMedia = Array.isArray(record.media) ? record.media.map(asRecord) : [];
  if (Array.isArray(record.firstListingPadResourceIds)) {
    const pads = record.firstListingPadResourceIds.map(clean);
    const rank = (item: Record<string, unknown>) => {
      const index = pads.indexOf(clean(item.sourceResourceId));
      return index < 0 ? pads.length : index;
    };
    rawMedia.sort((a, b) => rank(a) - rank(b));
  }
  const generatedColors = Array.isArray(asRecord(record.generatedSkcMedia).colors)
    ? (asRecord(record.generatedSkcMedia).colors as unknown[]).map(asRecord)
    : [];
  const { colorAxis } = parseVariantAxes(content);
  const enabledSkus = parseEnabledSkus(content);

  const colorOrder = new Set<string>();
  if (colorAxis && Array.isArray(record.skus)) {
    const selectedColors = new Set(
      enabledSkus.flatMap((sku) =>
        sku.selections.filter((sel) => sel.axisCode === colorAxis.axisCode).map((sel) => sel.valueId),
      ),
    );
    for (const val of colorAxis.values) {
      if (selectedColors.has(val.valueId)) colorOrder.add(val.valueId);
    }
  } else {
    for (const val of colorAxis?.values ?? []) colorOrder.add(val.valueId);
    for (const item of rawMedia) colorOrder.add(clean(item.colorValueId));
    for (const gen of generatedColors) colorOrder.add(clean(gen.colorValueId));
    colorOrder.delete("");
  }

  const tasks: SheinPublicationMediaTask[] = [];
  for (const colorValueId of colorOrder) {
    const colorMedia = rawMedia.filter((item) => clean(item.colorValueId) === colorValueId);
    const detailItems = colorMedia.filter((item) => {
      const role = clean(item.sourceRole).toLowerCase();
      return role !== "swatch" && role !== "square" && Boolean(clean(item.assetRef));
    });
    const seenRefs = new Set<string>();
    let sort = 1;
    for (const item of detailItems) {
      const assetRef = clean(item.assetRef);
      const dedupeKey = mediaDedupeKey(assetRef);
      if (!assetRef || (seenRefs.has(dedupeKey) && !clean(item.sourceResourceId).startsWith("library:"))) {
        continue;
      }
      seenRefs.add(dedupeKey);
      const sourceResourceId = clean(item.sourceResourceId) || undefined;
      tasks.push({
        colorValueId,
        ...(item.restoreAfterPads === true ? { restoreAfterPads: true } : {}),
        imageType: sort === 1 ? 1 : 2,
        imageSort: sort,
        assetRef,
        ...(sourceResourceId ? { sourceResourceId } : {}),
      });
      sort += 1;
    }
    const gen = generatedColors.find((entry) => clean(entry.colorValueId) === colorValueId);
    const squareRef = clean(asRecord(gen?.square).assetRef);
    if (squareRef) {
      tasks.push({
        colorValueId,
        imageType: 5,
        imageSort: sort,
        assetRef: squareRef,
      });
      sort += 1;
    }
    const swatchRef = clean(asRecord(gen?.swatch).assetRef);
    if (swatchRef) {
      tasks.push({
        colorValueId,
        imageType: 6,
        imageSort: sort,
        assetRef: swatchRef,
      });
    }
  }
  return tasks;
}

export function computeFirstListingMediaReceipts(
  content: unknown,
  uploadedUrls: Map<string, string>,
): { firstListingPads: FirstListingPad[]; firstListingGalleries: FirstListingTarget["galleries"] } {
  const record = asRecord(content);
  const padIds = Array.isArray(record.firstListingPadResourceIds)
    ? record.firstListingPadResourceIds.map(clean).filter(Boolean)
    : [];
  if (!padIds.length) return { firstListingPads: [], firstListingGalleries: [] };

  const padIdSet = new Set(padIds);
  const { colorAxis } = parseVariantAxes(content);
  const colorLabelById = new Map(
    (colorAxis?.values ?? []).map((v) => [v.valueId, v.platformValueLabel || v.sourceLabel || v.valueId]),
  );
  const tasks = collectPublicationMediaTasks(content).filter(
    (task) => task.imageType === 1 || task.imageType === 2,
  );

  const byColor = new Map<string, SheinPublicationMediaTask[]>();
  for (const task of tasks) {
    const list = byColor.get(task.colorValueId) ?? [];
    list.push(task);
    byColor.set(task.colorValueId, list);
  }

  const firstListingPads: FirstListingPad[] = [];
  const firstListingGalleries: FirstListingTarget["galleries"] = [];

  for (const [colorValueId, colorTasks] of byColor.entries()) {
    const colorLabel = colorLabelById.get(colorValueId) ?? colorValueId;
    const platformImageIds: string[] = [];
    const restoreUrls: string[] = [];
    for (const task of colorTasks) {
      const url = uploadedUrls.get(mediaUploadKey(task)) ?? uploadedUrls.get(task.assetRef) ?? "";
      const pathname = extractImagePathname(url);
      if (!pathname) continue;
      if (task.restoreAfterPads) {
        restoreUrls.push(url);
        continue;
      }
      platformImageIds.push(pathname);
      if (task.sourceResourceId && padIdSet.has(task.sourceResourceId)) {
        firstListingPads.push({
          color: colorLabel,
          resourceId: task.sourceResourceId,
          platformImageId: pathname,
        });
      }
    }
    if (platformImageIds.length) {
      firstListingGalleries.push({
        color: colorLabel,
        platformImageIds,
        ...(restoreUrls.length ? { restoreUrls } : {}),
      });
    }
  }

  return { firstListingPads, firstListingGalleries };
}

export function createOpenApiMediaOps(transport: OpenApiTransport) {
  async function uploadPic(
    credentials: SheinOpenApiStoreCredentials,
    input: { filePath?: string; fileBuffer?: Buffer; imageType: SheinUploadPicImageType; fileName?: string },
    prepare = false,
  ): Promise<SheinUploadPicResult> {
    const filePath = clean(input.filePath);
    if (!input.fileBuffer && !filePath) {
      throw new StoreRequestError("invalid_request", "Image filePath is required.", 400);
    }
    const resolvedPath = filePath ? resolveLocalMediaPath(filePath) : "";
    const original = input.fileBuffer ?? (await readFile(resolvedPath));
    const image = prepare ? await prepareUploadImage(original, input.imageType) : undefined;
    const fileBuffer = image?.data ?? original;
    const resolvedName = image
      ? `product.${image.extension}`
      : clean(input.fileName) || (filePath ? basename(filePath) : "") || "image.jpg";
    const formData = new FormData();
    formData.append("image_type", String(input.imageType));
    formData.append(
      "file",
      new Blob([new Uint8Array(fileBuffer)], { type: inferImageMimeType(resolvedName) }),
      resolvedName,
    );
    const info = await transport.postMultipartBusinessApi<Record<string, unknown>>(
      credentials,
      "/open-api/goods/upload-pic",
      formData,
      { language: "zh-cn" },
    );
    const imageUrl = clean(info?.image_url ?? info?.imageUrl);
    if (!imageUrl) {
      throw new StoreRequestError(
        "shein_openapi_invalid_response",
        "SHEIN upload-pic response is missing image_url.",
        409,
      );
    }
    const width = finiteNumber(info?.width);
    const height = finiteNumber(info?.height);
    const size = finiteNumber(info?.size);
    const imageHexType = clean(info?.image_hex_type ?? info?.imageHexType) || undefined;
    return {
      imageUrl,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(size !== undefined ? { size } : {}),
      ...(imageHexType ? { imageHexType } : {}),
    };
  }

  async function transformPic(
    credentials: SheinOpenApiStoreCredentials,
    input: { originalUrl: string; imageType: SheinUploadPicImageType },
  ): Promise<{ imageUrl: string }> {
    const originalUrl = clean(input.originalUrl);
    if (!originalUrl) {
      throw new StoreRequestError("invalid_request", "originalUrl is required.", 400);
    }
    const info = await transport.postBusinessApi<Record<string, unknown>>(
      credentials,
      "/open-api/goods/transform-pic",
      {
        image_type: input.imageType,
        original_url: originalUrl,
      },
      { language: "zh-cn" },
    );
    const imageUrl = clean(info?.transformed ?? info?.image_url ?? info?.imageUrl);
    if (!imageUrl) {
      throw new StoreRequestError(
        "shein_openapi_invalid_response",
        "SHEIN transform-pic response is missing transformed URL.",
        409,
      );
    }
    return { imageUrl };
  }

  async function uploadPublicationMedia(
    credentials: SheinOpenApiStoreCredentials,
    staged: StagedOpenApiPublication,
    batchSize = 0,
    imageHashByKey?: Record<string, string>,
    inlineMedia?: Record<string, string>,
    hadCacheProgress = false,
  ): Promise<{
    mismatches: string[];
    firstListingPads: FirstListingPad[];
    firstListingGalleries: FirstListingTarget["galleries"];
  }> {
    const tasks = collectPublicationMediaTasks(staged.content);
    if (!tasks.length) {
      return {
        mismatches: ["At least one local product image is required."],
        firstListingPads: [],
        firstListingGalleries: [],
      };
    }
    const prepare = batchSize > 0;
    const inFlightByHash = new Map<string, Promise<string>>();
    const uploadSingleTask = async (task: (typeof tasks)[number]): Promise<string> => {
      for (let retry = 0; ; retry++) {
        try {
          const inlineBase64 = inlineMedia?.[task.assetRef];
          return /^https?:\/\//i.test(task.assetRef)
            ? isSheinHostedImageUrl(task.assetRef)
              ? task.assetRef
              : (await transformPic(credentials, { originalUrl: task.assetRef, imageType: task.imageType })).imageUrl
            : (
                await uploadPic(
                  credentials,
                  {
                    filePath: task.assetRef,
                    ...(inlineBase64 ? { fileBuffer: Buffer.from(inlineBase64, "base64") } : {}),
                    imageType: task.imageType,
                  },
                  prepare,
                )
              ).imageUrl;
        } catch (error) {
          const status = error instanceof StoreRequestError ? Number(error.details.status) : 0;
          const rateLimited =
            error instanceof StoreRequestError
            && error.code === "shein_openapi_rejected"
            && /限流|频繁|rate\s*limit|too\s*many|qps|frequency|busy/i.test(error.message);
          const transient =
            error instanceof StoreRequestError
            && (error.code === "shein_openapi_network_error"
              || status === 408
              || status === 429
              || status >= 500
              || rateLimited);
          if (!transient || retry >= 3) throw error;
          await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** retry));
        }
      }
    };
    const uploadTask = async (task: (typeof tasks)[number]) => {
      const cacheKey = mediaUploadKey(task);
      if (staged.uploadedUrls.has(cacheKey)) return;
      const hashKey = imageHashByKey?.[cacheKey];
      if (hashKey) {
        let pending = inFlightByHash.get(hashKey);
        if (!pending) {
          pending = uploadSingleTask(task);
          inFlightByHash.set(hashKey, pending);
        }
        try {
          const url = await pending;
          staged.uploadedUrls.set(cacheKey, url);
        } catch (error) {
          inFlightByHash.delete(hashKey);
          throw error;
        }
        return;
      }
      const url = await uploadSingleTask(task);
      staged.uploadedUrls.set(cacheKey, url);
    };
    const isTaskAvailable = (task: (typeof tasks)[number]) =>
      inlineMedia === undefined
      || /^https?:\/\//i.test(task.assetRef)
      || Boolean(inlineMedia[task.assetRef])
      || existsSync(resolveLocalMediaPath(task.assetRef));
    if (batchSize > 1) {
      const pendingByKey = new Map<string, (typeof tasks)[number]>();
      const selectedHashes = new Set<string>();
      for (const task of tasks) {
        const key = mediaUploadKey(task);
        if (staged.uploadedUrls.has(key) || pendingByKey.has(key) || !isTaskAvailable(task)) continue;
        const hashKey = imageHashByKey?.[key];
        if (hashKey && selectedHashes.has(hashKey)) {
          pendingByKey.set(key, task);
          continue;
        }
        if (selectedHashes.size >= batchSize || (!hashKey && pendingByKey.size >= batchSize)) continue;
        pendingByKey.set(key, task);
        if (hashKey) selectedHashes.add(hashKey);
        if (!imageHashByKey && pendingByKey.size >= batchSize) break;
      }
      if (pendingByKey.size > 0) {
        await Promise.all([...pendingByKey.values()].map(uploadTask));
      } else if (!hadCacheProgress) {
        const firstMissing = tasks.find((task) => !staged.uploadedUrls.has(mediaUploadKey(task)));
        if (firstMissing) await uploadTask(firstMissing);
      }
    } else {
      let uploadedAny = false;
      for (const task of tasks) {
        const cacheKey = mediaUploadKey(task);
        if (staged.uploadedUrls.has(cacheKey) || !isTaskAvailable(task)) continue;
        await uploadTask(task);
        uploadedAny = true;
        if (batchSize === 1) break;
      }
      if (!uploadedAny && !hadCacheProgress) {
        const firstMissing = tasks.find((task) => !staged.uploadedUrls.has(mediaUploadKey(task)));
        if (firstMissing) await uploadTask(firstMissing);
      }
    }
    const receipts = computeFirstListingMediaReceipts(staged.content, staged.uploadedUrls);
    staged.firstListingPads = receipts.firstListingPads;
    staged.firstListingGalleries = receipts.firstListingGalleries;
    return {
      mismatches: [],
      firstListingPads: receipts.firstListingPads,
      firstListingGalleries: receipts.firstListingGalleries,
    };
  }

  return {
    uploadPic: (
      credentials: SheinOpenApiStoreCredentials,
      input: { filePath?: string; fileBuffer?: Buffer; imageType: SheinUploadPicImageType; fileName?: string },
    ) => uploadPic(credentials, input, false),
    transformPic,
    uploadPublicationMedia,
  };
}
