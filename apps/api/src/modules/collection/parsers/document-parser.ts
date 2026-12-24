import { inspectImage, inspectVideo } from "../media-helpers.js";
import {
  extractPackageParameters,
  packageDimensionsFrom,
  type PackageParameters,
} from "../package-parameters.js";
import { inferStandardCategory } from "../standard-categories.js";
import type {
  CapturedMediaCandidate,
  CapturedProduct,
  CapturedVideoCandidate,
  SourcePlatform,
} from "../types.js";
import { normalizeSourceUrl } from "../url.js";

export interface StructuredProductDocument {
  title: string;
  language?: string;
  category?: string;
  categoryPath?: string[];
  standardCategoryId?: CapturedProduct["standardCategoryId"];
  attributes?: Array<{
    attributeId?: string | null;
    name: string;
    valueId?: string | null;
    value: string;
  }>;
  variants?: CapturedProduct["variants"];
  offers?: Array<{
    sku?: string;
    amount: string;
    currency: string;
    executable?: boolean;
    discounted?: boolean;
  }>;
  images: Array<{
    url: string;
    role?: CapturedMediaCandidate["role"];
    width?: number;
    height?: number;
    skcId?: string;
  }>;
  videos?: Array<{ url: string; skcId?: string }>;
  skcId?: string;
}

interface PackInfoEntry {
  sku1?: string;
  sku2?: string;
  sku3?: string;
  skuId?: string;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  volumeCubicCm?: number;
  weightGrams?: number;
}

interface StoredSkuSelection {
  valueId: string;
}

interface StoredSkuVariant {
  sourceSkuId: string;
  selections: StoredSkuSelection[];
}

interface StoredVariantAxis {
  values: Array<{ valueId: string; label: string }>;
}

async function mapMediaPool<T, R>(
  items: T[],
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  let failure: unknown;
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      while (!failed && next < items.length) {
        const index = next++;
        try {
          results[index] = await work(items[index]!, index);
        } catch (error) {
          failed = true;
          failure = error;
        }
      }
    }),
  );
  if (failed) throw failure;
  return results;
}

function mediaIdentity(value: string): string {
  try {
    const url = new URL(value);
    return `${url.hostname}${url.pathname}`;
  } catch {
    return value;
  }
}

export async function parseCapturedProductDocument(
  platform: SourcePlatform,
  submittedUrl: string,
  html: string,
  loadMedia: (url: string) => Promise<{ body: Uint8Array; mimeType?: string }>,
  structuredOverride?: StructuredProductDocument,
): Promise<CapturedProduct> {
  const normalized = normalizeSourceUrl(submittedUrl, "detail");
  if (!normalized || normalized.platform !== platform || !normalized.productId) {
    throw new Error("The captured page is not a supported product detail URL.");
  }
  const parsed =
    structuredOverride
    ?? parseEmbeddedFixture(html)
    ?? parseJsonLdProduct(html)
    ?? parseDomFallback(html, platform);
  const fallbackImages = platform === "1688" ? parseDomFallback(html, platform).images : [];
  const withPageImages =
    platform === "1688" && structuredOverride
      ? {
          ...parsed,
          images: [
            ...parsed.images,
            ...fallbackImages.filter(
              (image) => !parsed.images.some((existing) => existing.url === image.url),
            ),
          ],
        }
      : parsed;
  const structured = platform === "1688" ? add1688PageVideos(withPageImages, html) : withPageImages;
  const loadedMedia = new Map<string, Promise<{ body: Uint8Array; mimeType?: string }>>();
  const loadOriginalMedia = (url: string) => {
    const existing = loadedMedia.get(url);
    if (existing) return existing;
    const loaded = loadMedia(url);
    loadedMedia.set(url, loaded);
    return loaded;
  };
  const mediaFailures: Array<{ error: unknown; sourceIndex: number }> = [];
  const loadedMediaCandidates = await mapMediaPool(structured.images, async (image, index) => {
    try {
      const loaded = await loadOriginalMedia(image.url);
      const imageMetadata = inspectImage(loaded.body, loaded.mimeType);
      return {
        sourceIndex: index,
        candidate: {
          url: image.url,
          logicalId: image.role === "main" || index === 0 ? "main" : mediaIdentity(image.url),
          role: image.role ?? (index === 0 ? "main" : "gallery"),
          width: imageMetadata.width,
          height: imageMetadata.height,
          mimeType: imageMetadata.mimeType,
          body: loaded.body,
          ...(image.skcId ?? structured.skcId
            ? { skcId: image.skcId ?? structured.skcId }
            : {}),
        } satisfies CapturedMediaCandidate,
      };
    } catch (error) {
      mediaFailures.push({ error, sourceIndex: index });
      return undefined;
    }
  });
  const availableMedia = loadedMediaCandidates.filter(
    (loaded): loaded is NonNullable<typeof loaded> => Boolean(loaded),
  );
  if (!availableMedia.length && mediaFailures.length) throw mediaFailures[0]!.error;
  const mediaIndexMap = new Map(
    availableMedia.map(({ sourceIndex }, index) => [sourceIndex, index]),
  );
  const mediaCandidates = availableMedia.map(({ candidate }) => candidate);
  const mainImageFailed = mediaFailures.some(({ sourceIndex }) => {
    const image = structured.images[sourceIndex];
    return image?.role === "main" || (!image?.role && sourceIndex === 0);
  });
  if (
    mainImageFailed
    && mediaCandidates.length
    && !mediaCandidates.some(({ role }) => role === "main")
  ) {
    mediaCandidates[0] = { ...mediaCandidates[0]!, logicalId: "main", role: "main" };
  }
  const videoCandidates = await mapMediaPool(structured.videos ?? [], async (video) => {
    const loaded = await loadMedia(video.url);
    const videoMetadata = inspectVideo(loaded.body, loaded.mimeType);
    return {
      url: video.url,
      mimeType: videoMetadata.mimeType,
      body: loaded.body,
      ...(video.skcId ?? structured.skcId
        ? { skcId: video.skcId ?? structured.skcId }
        : {}),
    } satisfies CapturedVideoCandidate;
  });
  const offers = structured.offers ?? [];
  const parsedVariants: CapturedProduct["variants"] =
    structured.variants
    ?? (offers.some((offer) => offer.sku)
      ? {
          axes: [],
          skus: offers
            .filter((offer) => offer.sku)
            .map((offer) => ({
              sourceSkuId: offer.sku!,
              enabled: offer.executable === true,
              selections: [],
            })),
        }
      : { axes: [], skus: [] });
  const variants = {
    ...parsedVariants,
    skus: parsedVariants.skus.map((sku) => ({
      ...sku,
      ...(sku.mediaCandidateIndexes
        ? {
            mediaCandidateIndexes: sku.mediaCandidateIndexes.flatMap(
              (index) => mediaIndexMap.get(index) ?? [],
            ),
          }
        : {}),
    })),
  };
  const packInfo = platform === "1688" ? extract1688PackInfo(html) : [];
  const standardCategoryId =
    structured.standardCategoryId
    ?? inferStandardCategory({
      title: structured.title,
      ...(structured.category ? { categoryName: structured.category } : {}),
      ...(structured.categoryPath ? { categoryPath: structured.categoryPath } : {}),
      attributes: structured.attributes ?? [],
    });
  const packageParameters =
    productPackageParameters(packInfo) ?? extractPackageParameters(structured.attributes ?? []);
  return {
    productId: normalized.productId,
    canonicalUrl: normalized.canonicalUrl,
    title: {
      language: structured.language ?? (platform === "1688" ? "zh-CN" : "en"),
      text: structured.title,
    },
    ...(structured.category
      ? {
          sourceCategory: {
            name: structured.category,
            path: structured.categoryPath ?? [structured.category],
          },
        }
      : {}),
    ...(standardCategoryId ? { standardCategoryId } : {}),
    attributes: structured.attributes ?? [],
    variants: attach1688SkuPackages(variants, packInfo),
    priceCandidates: offers.map((offer) => ({
      amount: offer.amount,
      currency: offer.currency,
      executable: offer.executable === true,
      ...(offer.discounted !== undefined ? { discounted: offer.discounted } : {}),
    })),
    ...(packageParameters ? { package: packageParameters } : {}),
    mediaCandidates,
    videoCandidates,
    rawEvidence: new TextEncoder().encode(html),
    rawEvidenceKind: "html",
    rawEvidenceMimeType: "text/html; charset=utf-8",
    rawEvidenceExtension: "html",
  };
}

export function extract1688PackInfo(value: unknown): PackInfoEntry[] {
  if (typeof value === "string") {
    const embedded = extractEmbeddedPackInfo(value);
    return embedded.length ? embedded : parse1688PackInfoTable(value);
  }
  return [];
}

function extractEmbeddedPackInfo(html: string): PackInfoEntry[] {
  const marker = /\\?"pieceWeightScaleInfo\\?"\s*:\s*/g;
  for (const match of html.matchAll(marker)) {
    const start = html.indexOf("[", (match.index ?? 0) + match[0].length);
    if (start < 0) continue;
    const end = balancedArrayEnd(html, start);
    if (end < 0) continue;
    try {
      const parsed = JSON.parse(html.slice(start, end + 1).replaceAll('\\"', '"'));
      const entries = Array.isArray(parsed) ? parsed.flatMap(packInfoEntry) : [];
      if (entries.length) return entries;
    } catch {
      // Continue scanning unrelated scripts.
    }
  }
  return [];
}

function packInfoEntry(value: unknown): PackInfoEntry[] {
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const sku1 = textValue(record.sku1);
  const sku2 = textValue(record.sku2);
  const sku3 = textValue(record.sku3);
  const skuId = textValue(record.skuId === undefined ? undefined : String(record.skuId));
  const lengthCm = positiveNumber(record.length);
  const widthCm = positiveNumber(record.width);
  const heightCm = positiveNumber(record.height);
  const volumeCubicCm = positiveNumber(record.volume);
  const weightGrams = positiveNumber(record.weight);
  const entry: PackInfoEntry = {};
  if (sku1) entry.sku1 = sku1;
  if (sku2) entry.sku2 = sku2;
  if (sku3) entry.sku3 = sku3;
  if (skuId) entry.skuId = skuId;
  if (lengthCm !== undefined) entry.lengthCm = lengthCm;
  if (widthCm !== undefined) entry.widthCm = widthCm;
  if (heightCm !== undefined) entry.heightCm = heightCm;
  if (volumeCubicCm !== undefined) entry.volumeCubicCm = volumeCubicCm;
  if (weightGrams !== undefined) entry.weightGrams = weightGrams;
  return Object.keys(entry).length ? [entry] : [];
}

function parse1688PackInfoTable(html: string): PackInfoEntry[] {
  const table = /<table[^>]*>([\s\S]*?)<\/table>/i.exec(
    htmlElementById(html, "productPackInfo"),
  )?.[1];
  if (!table) return [];
  const headers = [...table.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((match) =>
    stripTags(decodeHtml(match[1]!)).trim(),
  );
  if (!headers.length) return [];
  return [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].flatMap((row) => {
    const cells = [...row[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) =>
      stripTags(decodeHtml(cell[1]!)).trim(),
    );
    if (!cells.length) return [];
    const cell = (header: RegExp) => {
      const index = headers.findIndex((label) => header.test(label));
      return index >= 0 ? cells[index] : undefined;
    };
    return packInfoEntry({
      sku1: cell(/颜色/),
      sku2: cell(/尺码/),
      length: cell(/长/),
      width: cell(/宽/),
      height: cell(/高/),
      volume: cell(/体积/),
      weight: cell(/重量/),
    });
  });
}

export function rebuild1688PackageParameters<
  S extends StoredSkuVariant,
  A extends StoredVariantAxis,
>(input: {
  html: string;
  axes: A[];
  skus: S[];
}): {
  package?: PackageParameters;
  skus: Array<S & { package?: PackageParameters }>;
} | undefined {
  const entries = extract1688PackInfo(input.html);
  if (!entries.length) return undefined;
  const parameters = productPackageParameters(entries);
  return {
    ...(parameters ? { package: parameters } : {}),
    skus: attach1688SkuPackages<S, A>({ axes: input.axes, skus: input.skus }, entries).skus,
  };
}

function attach1688SkuPackages<S extends StoredSkuVariant, A extends StoredVariantAxis>(
  variants: { axes: A[]; skus: S[] },
  entries: PackInfoEntry[],
): { axes: A[]; skus: S[] } {
  if (!entries.length || !variants.skus.length) return variants;
  const bySkuId = new Map(
    entries.flatMap((entry) => (entry.skuId ? ([[entry.skuId, entry]] as const) : [])),
  );
  const byLabels = new Map(
    entries.flatMap((entry) => {
      const key = packInfoLabelKey(entry);
      return key ? ([[key, entry]] as const) : [];
    }),
  );
  const labelByValueId = new Map(
    variants.axes.flatMap((axis) =>
      axis.values.map((value) => [value.valueId, value.label] as const),
    ),
  );
  return {
    ...variants,
    skus: variants.skus.map((sku) => {
      const selectionKey = sku.selections
        .flatMap((selection) => labelByValueId.get(selection.valueId) ?? [])
        .sort()
        .join("|");
      const entry =
        bySkuId.get(sku.sourceSkuId) || (selectionKey ? byLabels.get(selectionKey) : undefined);
      const parameters = entry ? packageParametersOf(entry) : undefined;
      return parameters ? { ...sku, package: parameters } : sku;
    }),
  };
}

function packInfoLabelKey(entry: PackInfoEntry): string | undefined {
  const labels = [entry.sku1, entry.sku2, entry.sku3].filter((label): label is string =>
    Boolean(label),
  );
  return labels.length ? labels.sort().join("|") : undefined;
}

function packageParametersOf(entry: PackInfoEntry): PackageParameters | undefined {
  const dimensionsCm = packageDimensionsFrom(entry.lengthCm, entry.widthCm, entry.heightCm);
  const weightGrams =
    entry.weightGrams === undefined ? undefined : Math.round(entry.weightGrams);
  const volumeCubicCm =
    entry.volumeCubicCm === undefined ? undefined : Math.round(entry.volumeCubicCm);
  if (!dimensionsCm && weightGrams === undefined && volumeCubicCm === undefined) return undefined;
  return {
    ...(weightGrams !== undefined ? { weightGrams } : {}),
    ...(dimensionsCm ? { dimensionsCm } : {}),
    ...(volumeCubicCm !== undefined ? { volumeCubicCm } : {}),
  };
}

function productPackageParameters(entries: PackInfoEntry[]): PackageParameters | undefined {
  const parameters = entries.map(packageParametersOf);
  if (!parameters.length || parameters.some((value) => value === undefined)) return undefined;
  const usable = parameters as PackageParameters[];
  const skuScoped = entries.some((entry) => Boolean(entry.skuId) || Boolean(packInfoLabelKey(entry)));
  if (!skuScoped) return usable[0];
  return usable.every((value) => JSON.stringify(value) === JSON.stringify(usable[0]))
    ? usable[0]
    : undefined;
}

function textValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value.trim())
        : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function balancedArrayEnd(value: string, start: number): number {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = start; index < value.length; index += 1) {
    const character = value[index]!;
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === "[") depth += 1;
    else if (character === "]" && --depth === 0) return index;
  }
  return -1;
}

export function original1688ImageUrl(value: string): string {
  try {
    const url = new URL(value.startsWith("//") ? `https:${value}` : value);
    url.pathname = url.pathname
      .replace(/_(?:sum|\d+x\d+(?:q\d+)?)(?:\.[a-z0-9]+)?$/i, "")
      .replace(/_\.(?:avif|webp)$/i, "");
    for (const parameter of [
      "w",
      "width",
      "h",
      "height",
      "resize",
      "quality",
      "q",
      "x-oss-process",
    ]) {
      url.searchParams.delete(parameter);
    }
    return url.toString();
  } catch {
    return value;
  }
}

function add1688PageVideos(
  structured: StructuredProductDocument,
  html: string,
): StructuredProductDocument {
  const existing = structured.videos ?? [];
  const urls = new Set(existing.map(({ url }) => url));
  const videos = [...existing];
  for (const match of html.matchAll(/"videoUrl"\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
    const decoded = decodeJsonString(match[1]!);
    if (!decoded) continue;
    const url = normalizeMediaUrl(decoded);
    if (!url || urls.has(url)) continue;
    urls.add(url);
    videos.push({ url });
  }
  return videos.length === existing.length ? structured : { ...structured, videos };
}

function decodeJsonString(value: string): string | undefined {
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    return undefined;
  }
}

function normalizeMediaUrl(value: string): string | undefined {
  try {
    const url = new URL(value.startsWith("//") ? `https:${value}` : value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function parseEmbeddedFixture(html: string): StructuredProductDocument | undefined {
  const match = /<script[^>]*data-collection-product[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  return match ? (JSON.parse(decodeHtml(match[1]!.trim())) as StructuredProductDocument) : undefined;
}

export function parseJsonLdProduct(html: string): StructuredProductDocument | undefined {
  const scripts = [
    ...html.matchAll(
      /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
    ),
  ];
  for (const script of scripts) {
    try {
      const root = JSON.parse(decodeHtml(script[1]!.trim())) as Record<string, unknown>;
      const candidates = Array.isArray(root)
        ? (root as Array<Record<string, unknown>>)
        : ((root["@graph"] as Array<Record<string, unknown>> | undefined) ?? [root]);
      const product = candidates.find((value) => {
        const type = value?.["@type"];
        return type === "Product" || (Array.isArray(type) && type.includes("Product"));
      });
      if (!product?.name) continue;
      const rawImages = Array.isArray(product.image)
        ? product.image
        : [product.image].filter(Boolean);
      const rawVideos = Array.isArray(product.video)
        ? product.video
        : [product.video].filter(Boolean);
      const offersObj = product.offers as Record<string, unknown> | Array<Record<string, unknown>> | undefined;
      const rawOffers = Array.isArray(offersObj)
        ? offersObj
        : Array.isArray(offersObj?.offers)
          ? (offersObj.offers as Array<Record<string, unknown>>)
          : [offersObj].filter((x): x is Record<string, unknown> => Boolean(x));
      return {
        title: String(product.name),
        ...(product.sku ? { skcId: String(product.sku) } : {}),
        ...(product.category ? { category: String(product.category) } : {}),
        images: (
          rawImages as Array<string | { url?: string; contentUrl?: string; skcId?: string }>
        ).flatMap((image) => {
          const url = typeof image === "string" ? image : (image.url ?? image.contentUrl);
          return url
            ? [
                {
                  url: String(url),
                  ...(typeof image !== "string" && image.skcId ? { skcId: image.skcId } : {}),
                },
              ]
            : [];
        }),
        videos: (
          rawVideos as Array<
            string | { url?: string; contentUrl?: string; embedUrl?: string; skcId?: string }
          >
        ).flatMap((video) => {
          const url =
            typeof video === "string" ? video : (video.contentUrl ?? video.url ?? video.embedUrl);
          return url
            ? [
                {
                  url: String(url),
                  ...(typeof video !== "string" && video.skcId ? { skcId: video.skcId } : {}),
                },
              ]
            : [];
        }),
        offers: rawOffers.flatMap((offer) => {
          const amount =
            typeof offer.price === "string" || typeof offer.price === "number"
              ? String(offer.price)
              : undefined;
          const currency =
            typeof offer.priceCurrency === "string" && offer.priceCurrency.trim()
              ? offer.priceCurrency.toUpperCase()
              : undefined;
          const executable = explicitAvailability(offer.availability);
          return amount && currency && executable !== undefined
            ? [
                {
                  ...(offer.sku ? { sku: String(offer.sku) } : {}),
                  amount,
                  currency,
                  executable,
                },
              ]
            : [];
        }),
        attributes: Array.isArray(product.additionalProperty)
          ? (product.additionalProperty as Array<Record<string, unknown>>).map((property) => ({
              name: String(property.name),
              value: String(property.value),
            }))
          : [],
      };
    } catch {
      // Ignore malformed JSON-LD blocks.
    }
  }
  return undefined;
}

export function parseDomFallback(
  html: string,
  platform: SourcePlatform,
): StructuredProductDocument {
  const title =
    /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1]
    ?? /<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)/i.exec(html)?.[1]
    ?? "";
  const images =
    platform === "1688"
      ? [
          ...parseDomImages(htmlElementById(html, "gallery"), platform, "gallery"),
          ...parseDomImages(htmlElementById(html, "description"), platform, "detail"),
        ].map((image, index) => (index === 0 ? { ...image, role: "main" as const } : image))
      : parseDomImages(html, platform);
  const videos = [
    ...html.matchAll(/<(?:video|source)[^>]*(?:data-src|src)=["'](https?:\/\/[^"']+)["'][^>]*>/gi),
  ].map((match) => {
    const skcId = htmlAttribute(match[0], "data-skc-id");
    return { url: decodeHtml(match[1]!), ...(skcId ? { skcId } : {}) };
  });
  const skuTags = [...html.matchAll(/<[^>]*data-collection-sku[^>]*>/gi)];
  const skus = skuTags.flatMap((match) => {
    const sourceSkuId = htmlAttribute(match[0], "data-sku-id");
    const enabled = htmlAttribute(match[0], "data-enabled");
    return sourceSkuId && enabled
      ? [{ sourceSkuId, enabled: enabled === "true", selections: [] }]
      : [];
  });
  const attributes = [...html.matchAll(/<[^>]*data-collection-attribute[^>]*>/gi)].flatMap(
    (match) => {
      const name = htmlAttribute(match[0], "data-name");
      const value = htmlAttribute(match[0], "data-value");
      return name && value ? [{ name, value }] : [];
    },
  );
  const price = htmlMetaContent(html, "price");
  const currency = htmlMetaContent(html, "priceCurrency");
  const availability = explicitAvailability(htmlMetaContent(html, "availability"));
  return {
    title: stripTags(decodeHtml(title)).trim(),
    images,
    videos,
    attributes,
    variants: { axes: [], skus },
    offers:
      price && currency && availability !== undefined
        ? [{ amount: price, currency: currency.toUpperCase(), executable: availability }]
        : [],
  };
}

export function parse1688AttributeTable(
  html: string,
): Array<{ name: string; value: string }> {
  const table = htmlElementById(html, "productAttributes");
  return [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].flatMap((row) => {
    const cells = [...row[1]!.matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)]
      .map((cell) => stripTags(decodeHtml(cell[1]!)).trim())
      .filter(Boolean);
    return Array.from({ length: Math.floor(cells.length / 2) }, (_, index) => ({
      name: cells[index * 2]!,
      value: cells[index * 2 + 1]!,
    }));
  });
}

export function parseDomImages(
  html: string,
  platform: SourcePlatform,
  defaultRole?: CapturedMediaCandidate["role"],
): StructuredProductDocument["images"] {
  return [
    ...html.matchAll(/<img[^>]*(?:data-src|src)=["'](https?:\/\/[^"']+)["'][^>]*>/gi),
  ]
    .filter((match) => isProductImageUrl(platform, decodeHtml(match[1]!)))
    .map((match) => {
      const skcId = htmlAttribute(match[0], "data-skc-id");
      const role =
        (htmlAttribute(match[0], "data-collection-role") as
          | CapturedMediaCandidate["role"]
          | undefined) ?? defaultRole;
      return {
        url:
          platform === "1688"
            ? original1688ImageUrl(decodeHtml(match[1]!))
            : decodeHtml(match[1]!),
        ...(role ? { role } : {}),
        ...(skcId ? { skcId } : {}),
      };
    })
    .filter(
      (image, index, candidates) =>
        candidates.findIndex((candidate) => candidate.url === image.url) === index,
    )
    .map((image, index) => ({
      ...image,
      role: image.role ?? (index === 0 ? "main" : "gallery"),
    }));
}

function htmlElementById(html: string, id: string): string {
  const start = new RegExp(`<([a-z0-9]+)\\b[^>]*\\bid=["']${id}["'][^>]*>`, "i").exec(html);
  if (!start || start.index === undefined) return "";
  const tag = start[1]!;
  const token = new RegExp(`<\\/?${tag}\\b[^>]*>`, "gi");
  let depth = 0;
  const element = html.slice(start.index);
  for (const match of element.matchAll(token)) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return element.slice(0, (match.index ?? 0) + match[0].length);
  }
  return "";
}

function isProductImageUrl(platform: SourcePlatform, value: string): boolean {
  try {
    const url = new URL(value);
    if (/\.svg$/i.test(url.pathname)) return false;
    return platform !== "1688" || /(?:^|\.)cbu\d+\.alicdn\.com$/i.test(url.hostname);
  } catch {
    return false;
  }
}

function explicitAvailability(value: unknown): boolean | undefined {
  if (typeof value !== "string") return undefined;
  if (/\bInStock$/i.test(value)) return true;
  if (/\bOutOfStock$/i.test(value)) return false;
  return undefined;
}

function htmlAttribute(fragment: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}=["']([^"']+)["']`, "i").exec(fragment)?.[1];
}

function htmlMetaContent(html: string, itemprop: string): string | undefined {
  const tag = [...html.matchAll(/<meta[^>]+>/gi)]
    .map((match) => match[0])
    .find((candidate) => htmlAttribute(candidate, "itemprop") === itemprop);
  return tag ? htmlAttribute(tag, "content") : undefined;
}

function decodeHtml(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

function stripTags(value: string): string {
  return value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}
