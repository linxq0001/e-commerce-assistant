import type { BrowserContext, Page } from "playwright-core";
import { normalizeSourceUrl, type SourcePlatform } from "./collection-url.js";
import { SourceLoginRequiredError } from "./errors.js";
import { inspectImage, inspectVideo } from "./media-inspect.js";
import {
  extractPackageParameters,
  packageDimensionsFrom,
  type PackageParameters,
} from "./package-parameters.js";
import { inferStandardCategory, type StandardCategoryId } from "./standard-categories.js";

export type { SourcePlatform };

export interface CapturedMediaCandidate {
  url: string;
  role: "main" | "gallery" | "detail" | "sku";
  width: number;
  height: number;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  body: Uint8Array;
  logicalId?: string;
  skcId?: string;
}

export interface CapturedVideoCandidate {
  url: string;
  mimeType: "video/mp4" | "video/webm";
  body: Uint8Array;
  skcId?: string;
}

export interface CapturedProduct {
  productId: string;
  canonicalUrl: string;
  title: { language: string; text: string };
  sourceCategory?: { id?: string | null; name: string; path: string[] };
  standardCategoryId?: StandardCategoryId;
  attributes: Array<{
    attributeId?: string | null;
    name: string;
    valueId?: string | null;
    value: string;
  }>;
  variants: {
    axes: Array<{
      code: string;
      name?: string;
      values: Array<{ valueId: string; label: string }>;
    }>;
    skus: Array<{
      sourceSkuId: string;
      enabled: boolean;
      selections: Array<{ axisCode: string; valueId: string }>;
      package?: PackageParameters;
      mediaCandidateIndexes?: number[];
    }>;
  };
  priceCandidates: Array<{
    amount: string;
    currency: string;
    executable: boolean;
    discounted?: boolean;
  }>;
  package?: PackageParameters;
  mediaCandidates: CapturedMediaCandidate[];
  videoCandidates?: CapturedVideoCandidate[];
  rawEvidence: Uint8Array;
  rawEvidenceKind?: "html" | "json" | "network-response";
  rawEvidenceMimeType?: string;
  rawEvidenceExtension?: string;
}

export interface DiscoveredProducts {
  productUrls: string[];
  nextCursor?: string;
}

export interface CollectionSourceAdapter {
  readonly platform: SourcePlatform;
  readonly parserVersion: string;
  connect(
    context: BrowserContext,
    options?: { waitForLogin?: boolean; recoveryUrl?: string },
  ): Promise<"connected" | "needs_login">;
  captureProduct(context: BrowserContext, url: string): Promise<CapturedProduct>;
  discoverProducts(
    context: BrowserContext,
    url: string,
    cursor?: string,
  ): Promise<DiscoveredProducts>;
}

const parserVersions: Record<SourcePlatform, string> = {
  "1688": "1688-product-page-1.6.0",
  shein: "shein-product-page-1.0.0",
  aliexpress: "aliexpress-product-page-1.0.0",
};

const landingPages: Record<SourcePlatform, string> = {
  "1688": "https://work.1688.com/",
  shein: "https://us.shein.com/",
  aliexpress: "https://www.aliexpress.com/",
};

const authenticationMarkers: Record<
  SourcePlatform,
  { cookieNames: RegExp; selectors: string }
> = {
  "1688": {
    cookieNames: /^(?:cookie2|login|member_id|user_id|_nk_)$/i,
    selectors:
      '[class*="login-info"] [class*="user"], [class*="member"] [class*="avatar"], a[href*="logout"]',
  },
  shein: {
    cookieNames: /^(?:memberId|member_id|user_id|login_token)$/i,
    selectors: '[data-testid*="user-avatar"], [class*="user-avatar"], a[href*="logout"]',
  },
  aliexpress: {
    cookieNames: /^(?:member_id|user_id|login_token)$/i,
    selectors:
      '[data-role="user-account"], [class*="user-account"] [class*="avatar"], a[href*="logout"]',
  },
};

interface StructuredProductDocument {
  title: string;
  language?: string;
  category?: string;
  categoryPath?: string[];
  standardCategoryId?: StandardCategoryId;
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

async function mapMediaPool<T, R>(
  items: T[],
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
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

export function createSourceAdapters(): Record<SourcePlatform, CollectionSourceAdapter> {
  return {
    "1688": createAdapter("1688"),
    shein: createAdapter("shein"),
    aliexpress: createAdapter("aliexpress"),
  };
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
  const structured =
    platform === "1688" ? add1688PageVideos(withPageImages, html) : withPageImages;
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
  const variants: CapturedProduct["variants"] = {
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
    productPackageParameters(packInfo)
    ?? extractPackageParameters(structured.attributes ?? []);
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

function createAdapter(platform: SourcePlatform): CollectionSourceAdapter {
  return {
    platform,
    parserVersion: parserVersions[platform],
    connect: async (context, options) => {
      const page = await pageFor(context);
      await page.goto(options?.recoveryUrl ?? landingPages[platform], {
        waitUntil: "domcontentloaded",
      });
      if (!options?.waitForLogin) {
        return (await connectionAuthenticated(page, platform)) ? "connected" : "needs_login";
      }
      await page.bringToFront();
      const deadline = Date.now() + Number(process.env.COLLECTION_LOGIN_WAIT_MS ?? 120_000);
      let authenticatedChecks = 0;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        authenticatedChecks = (await connectionAuthenticated(page, platform))
          ? authenticatedChecks + 1
          : 0;
        if (authenticatedChecks >= 2) return "connected";
      }
      return "needs_login";
    },
    captureProduct: async (context, url) => {
      return withNewPage(context, async (page) => {
        const skuResponse =
          platform === "1688"
            ? page.waitForResponse(is1688ProductResponse, { timeout: 15_000 }).catch(() => undefined)
            : undefined;
        try {
          await page.goto(url, { waitUntil: "domcontentloaded" });
        } catch (error) {
          if (
            !(error instanceof Error)
            || !/Timeout|ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_TIMED_OUT/.test(
              error.message,
            )
          ) {
            throw error;
          }
          await page.goto(url, { waitUntil: "domcontentloaded" });
        }
        if (await loginRequired(page)) throw new SourceLoginRequiredError(platform, url);
        const [pageTitle, pageText] = await Promise.all([
          typeof page.title === "function" ? page.title().catch(() => "") : "",
          page.locator("body").innerText().catch(() => ""),
        ]);
        const attributes = await (async () => {
          const rows = page.locator("table tr");
          if (typeof rows.evaluateAll !== "function") return [];
          return rows.evaluateAll((tableRows) =>
            tableRows.flatMap((row) => {
              const cells = [...row.querySelectorAll("th, td")]
                .map((cell) => cell.textContent?.trim() ?? "")
                .filter(Boolean);
              return Array.from({ length: Math.floor(cells.length / 2) }, (_, index) => ({
                name: cells[index * 2]!,
                value: cells[index * 2 + 1]!,
              }));
            }),
          );
        })();
        const structuredFromResponse = skuResponse
          ? await skuResponse.then(async (response) => {
              if (!response) return undefined;
              return structured1688Product(
                (await response.json()) as unknown,
                pageTitle,
                pageText,
                attributes,
              );
            })
          : undefined;
        const finalUrl = page.url();
        const pageHtml = await page.content();
        const pageAttributes =
          platform === "1688"
            ? merge1688Attributes(parse1688AttributeTable(pageHtml), attributes)
            : [];
        const structuredFromPage =
          platform === "1688"
            ? structured1688Product(
                pageHtml,
                pageTitle,
                pageText,
                pageAttributes.length ? pageAttributes : attributes,
              )
            : undefined;
        const detailImages =
          platform === "1688" ? await load1688DetailImages(page, pageHtml) : [];
        const structured1688 =
          structuredFromResponse || structuredFromPage
            ? {
                ...(structuredFromResponse ?? structuredFromPage!),
                ...(!structuredFromResponse?.category && structuredFromPage?.category
                  ? { category: structuredFromPage.category }
                  : {}),
                ...(!structuredFromResponse?.categoryPath && structuredFromPage?.categoryPath
                  ? { categoryPath: structuredFromPage.categoryPath }
                  : {}),
                ...(pageAttributes.length ? { attributes: pageAttributes } : {}),
                images: [
                  ...(structuredFromResponse?.images ?? []),
                  ...(structuredFromPage?.images ?? []),
                  ...detailImages,
                ],
              }
            : undefined;
        return parseCapturedProductDocument(
          platform,
          finalUrl,
          pageHtml,
          async (mediaUrl) => {
            const response = await page.request.get(mediaUrl, { timeout: 30_000, maxRetries: 2 });
            if (!response.ok()) {
              throw new Error(`Original media download failed with ${response.status()}.`);
            }
            const mimeType = response.headers()["content-type"]?.split(";")[0];
            return {
              body: await response.body(),
              ...(mimeType ? { mimeType } : {}),
            };
          },
          structured1688,
        );
      });
    },
    discoverProducts: async (context, url, cursor) => {
      return withNewPage(context, async (page) => {
        const requested = new URL(cursor ?? url);
        const requestedPage = collectionPage(requested);
        requested.searchParams.delete("collectionPage");
        const offerListResponse =
          platform === "1688"
            ? page
                .waitForResponse(is1688OfferListResponse, { timeout: 15_000 })
                .catch(() => undefined)
            : undefined;
        await page.goto(requested.toString(), { waitUntil: "domcontentloaded" });
        if (await loginRequired(page)) {
          throw new SourceLoginRequiredError(platform, requested.toString());
        }
        if (platform === "1688") {
          let response = await offerListResponse;
          for (let pageNumber = 1; response && pageNumber < requestedPage; pageNumber += 1) {
            const nextResponse = page
              .waitForResponse(is1688OfferListResponse, { timeout: 15_000 })
              .catch(() => undefined);
            const nextPage = page.getByRole("button", { name: /下一页/ });
            await nextPage.waitFor({ state: "visible" });
            await nextPage.click();
            response = await nextResponse;
          }
          if (response) {
            const discovered = structured1688OfferList(await response.text());
            const hasNext =
              discovered.total !== undefined
                ? requestedPage * 30 < discovered.total
                : discovered.productUrls.length === 30;
            return {
              productUrls: discovered.productUrls,
              ...(hasNext ? { nextCursor: collectionPageCursor(url, requestedPage + 1) } : {}),
            };
          }
        }
        if (await loginRequired(page)) {
          throw new SourceLoginRequiredError(platform, requested.toString());
        }
        const links = await page
          .locator("a[href]")
          .evaluateAll((anchors) =>
            anchors.map((anchor) => (anchor as unknown as { href: string }).href),
          );
        const directProducts = [...new Set(links)].filter(
          (link) => normalizeSourceUrl(link, "detail")?.platform === platform,
        );
        const next = page.locator('a[rel="next"], a.next, a[class*="next"]').first();
        const nextHref = (await next.count()) ? await next.getAttribute("href") : null;
        const nextCursor = nextHref ? new URL(nextHref, page.url()).toString() : undefined;
        return {
          productUrls: directProducts,
          ...(nextCursor && sameListScope(url, nextCursor) ? { nextCursor } : {}),
        };
      });
    },
  };
}

async function pageFor(context: BrowserContext): Promise<Page> {
  return context.pages()[0] ?? context.newPage();
}

async function withNewPage<T>(
  context: BrowserContext,
  work: (page: Page) => Promise<T>,
): Promise<T> {
  const page = await context.newPage();
  try {
    return await work(page);
  } finally {
    await page.close().catch(() => undefined);
  }
}

function sameListScope(initialUrl: string, nextUrl: string): boolean {
  const initial = new URL(initialUrl);
  const next = new URL(nextUrl);
  const initialList = normalizeSourceUrl(initialUrl, "list");
  const nextList = normalizeSourceUrl(nextUrl, "list");
  if (
    !initialList
    || !nextList
    || initialList.platform !== nextList.platform
    || initial.hostname !== next.hostname
    || initial.pathname !== next.pathname
  ) {
    return false;
  }
  const paginationParameters =
    /^(?:page|pageNo|pageNum|pageno|cursor|offset|start|collectionPage)$/i;
  const identityParameters = (url: URL) =>
    [...url.searchParams.entries()]
      .filter(([name]) => !paginationParameters.test(name))
      .sort(
        ([leftName, leftValue], [rightName, rightValue]) =>
          leftName.localeCompare(rightName) || leftValue.localeCompare(rightValue),
      );
  return JSON.stringify(identityParameters(initial)) === JSON.stringify(identityParameters(next));
}

function collectionPage(url: URL): number {
  const page = Number(url.searchParams.get("collectionPage") ?? "1");
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

function collectionPageCursor(initialUrl: string, page: number): string {
  const cursor = new URL(initialUrl);
  cursor.searchParams.set("collectionPage", String(page));
  return cursor.toString();
}

function is1688OfferListResponse(response: {
  url(): string;
  request(): { postData(): string | null };
}): boolean {
  return (
    response.url().includes("mtop.alibaba.alisite.cbu.server.moduleasyncservice")
    && response.request().postData()?.includes("Wp_pc_common_offerlist") === true
  );
}

function is1688ProductResponse(response: { url(): string }): boolean {
  const url = response.url();
  return (
    !/(?:punish|report|captcha)/.test(url)
    && (url.includes("queryofferskuselectormodel")
      || url.includes("mtop.1688.mmga.offerdetail.service"))
  );
}

export function structured1688OfferList(response: unknown): {
  productUrls: string[];
  total?: number;
} {
  for (const document of jsonDocuments(response)) {
    const discovered = find1688OfferList(document);
    if (discovered.productUrls.length) return discovered;
  }
  return { productUrls: [] };
}

function jsonDocuments(value: unknown, depth = 0): unknown[] {
  if (depth > 5) return [];
  if (typeof value === "string") {
    const parsed = parseJson(value);
    return parsed === undefined ? [] : [parsed, ...jsonDocuments(parsed, depth + 1)];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => jsonDocuments(entry, depth + 1));
  }
  if (value && typeof value === "object") {
    return [value, ...Object.values(value).flatMap((entry) => jsonDocuments(entry, depth + 1))];
  }
  return [];
}

function parseJson(value: string): unknown {
  const trimmed = value.trim();
  const json =
    trimmed.startsWith("{") || trimmed.startsWith("[")
      ? trimmed
      : /^[^(]+\((.*)\);?$/s.exec(trimmed)?.[1];
  if (!json) return undefined;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

function find1688OfferList(value: unknown): { productUrls: string[]; total?: number } {
  if (!value || typeof value !== "object") return { productUrls: [] };
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.offerList)) {
    const productUrls = [
      ...new Set(
        record.offerList.flatMap((offer) => {
          const id =
            offer && typeof offer === "object" ? (offer as { id?: unknown }).id : undefined;
          return (typeof id === "string" && /^\d+$/.test(id))
            || (typeof id === "number" && Number.isSafeInteger(id))
            ? [`https://detail.1688.com/offer/${id}.html`]
            : [];
        }),
      ),
    ];
    const total = numberValue(record.offerCount);
    return { productUrls, ...(total !== undefined ? { total } : {}) };
  }
  for (const child of Object.values(record)) {
    const discovered = find1688OfferList(child);
    if (discovered.productUrls.length) return discovered;
  }
  return { productUrls: [] };
}

function numberValue(value: unknown): number | undefined {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

// 1688 页面里的 leafCategoryName 是官方后台类目；卖家自填的「产品类别」只是个人编辑信息，不能当来源类目。
function find1688LeafCategoryName(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = find1688LeafCategoryName(item);
      if (found) return found;
    }
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const name = typeof record.leafCategoryName === "string" ? record.leafCategoryName.trim() : "";
  if (name) return name;
  for (const child of Object.values(record)) {
    const found = find1688LeafCategoryName(child);
    if (found) return found;
  }
  return undefined;
}

function mediaIdentity(input: string): string {
  const url = new URL(input);
  for (const parameter of ["w", "width", "h", "height", "resize", "quality", "q"]) {
    url.searchParams.delete(parameter);
  }
  return url.toString();
}

export function structured1688Product(
  response: unknown,
  pageTitle: string,
  pageText: string,
  attributes: Array<{ name: string; value: string }>,
): StructuredProductDocument | undefined {
  const documents = [...jsonDocuments(response), ...extract1688SkuModels(response)];
  const root = documents
    .flatMap((document) => [
      document,
      (document as { skuSelectorBizModel?: unknown }).skuSelectorBizModel,
      (document as { data?: { skuSelectorBizModel?: unknown } }).data?.skuSelectorBizModel,
      (document as { skuModel?: unknown }).skuModel,
      (document as { data?: { skuModel?: unknown } }).data?.skuModel,
    ])
    .find(
      (
        candidate,
      ): candidate is {
        originalSkuInfoMap?: Record<
          string,
          {
            skuId?: string | number;
            canBookCount?: number;
            price?: string;
          }
        >;
        skuInfoMap?: Record<
          string,
          {
            skuId?: string | number;
            canBookCount?: number;
            price?: string;
          }
        >;
        skuProps?: Array<{
          fid?: string | number;
          prop?: string;
          value?: Array<{ name?: string; imageUrl?: string }>;
        }>;
        skuSelectorModel?: {
          mainImageList?: Array<{ fullPathImageURI?: string }>;
        };
        mainImageList?: Array<{ fullPathImageURI?: string }>;
      } =>
        Boolean(
          candidate
            && typeof candidate === "object"
            && Array.isArray((candidate as { skuProps?: unknown }).skuProps)
            && ("originalSkuInfoMap" in candidate || "skuInfoMap" in candidate),
        ),
    );
  if (!root) return undefined;
  const galleryModel = documents
    .flatMap((document) => [
      document,
      (document as { data?: unknown }).data,
      (document as { result?: unknown }).result,
      (document as { result?: { data?: unknown } }).result?.data,
    ])
    .find(
      (
        candidate,
      ): candidate is {
        imageList?: Array<{ fullPathImageURI?: string }>;
        mainImageList?: Array<{ fullPathImageURI?: string }>;
        images?: Array<{ fullPathImageURI?: string }>;
      } =>
        Boolean(
          candidate
            && typeof candidate === "object"
            && (Array.isArray((candidate as { imageList?: unknown }).imageList)
              || Array.isArray((candidate as { mainImageList?: unknown }).mainImageList)),
        ),
    );
  const embeddedImageList = extract1688ImageList(response);
  const properties = root.skuProps ?? [];
  const axes = properties.map((property, index) => ({
    code: `source-${property.fid ?? index + 1}`,
    ...(property.prop?.trim() ? { name: property.prop.trim() } : {}),
    values: (property.value ?? []).flatMap((value, valueIndex) =>
      value.name
        ? [{ valueId: `${property.fid ?? index + 1}-${valueIndex + 1}`, label: value.name }]
        : [],
    ),
  }));
  const valueIds = new Map(
    properties.flatMap((property, axisIndex) =>
      (property.value ?? []).flatMap((value, valueIndex) =>
        value.name
          ? [[`${axisIndex}:${value.name}`, `${property.fid ?? axisIndex + 1}-${valueIndex + 1}`] as const]
          : [],
      ),
    ),
  );
  const mainImages =
    root.skuSelectorModel?.mainImageList
    ?? root.mainImageList
    ?? galleryModel?.mainImageList
    ?? galleryModel?.imageList
    ?? galleryModel?.images
    ?? embeddedImageList;
  const mediaIndexes = new Map<string, number>();
  let mediaIndex = mainImages.length;
  for (const [axisIndex, property] of properties.entries()) {
    for (const value of property.value ?? []) {
      if (!value.imageUrl || !value.name) continue;
      mediaIndexes.set(`${axisIndex}:${value.name}`, mediaIndex);
      mediaIndex += 1;
    }
  }
  const skuEntries = Object.entries(root.originalSkuInfoMap ?? root.skuInfoMap ?? {});
  const skus = skuEntries.flatMap(([rawSelections, sku]) => {
    if (sku.skuId === undefined) return [];
    const labels = decodeHtml(rawSelections).split(">");
    const mediaCandidateIndexes = labels.flatMap((label, axisIndex) => {
      const candidateIndex = mediaIndexes.get(`${axisIndex}:${label}`);
      return candidateIndex === undefined ? [] : [candidateIndex];
    });
    return [
      {
        sourceSkuId: String(sku.skuId),
        enabled: (sku.canBookCount ?? 0) > 0,
        selections: labels.flatMap((label, axisIndex) => {
          const axis = axes[axisIndex];
          const valueId = valueIds.get(`${axisIndex}:${label}`);
          return axis && valueId ? [{ axisCode: axis.code, valueId }] : [];
        }),
        ...(mediaCandidateIndexes.length ? { mediaCandidateIndexes } : {}),
      },
    ];
  });
  const prices = skuEntries.flatMap(([, sku]) =>
    sku.price && (sku.canBookCount ?? 0) > 0 ? [sku.price] : [],
  );
  const images = [
    ...mainImages.flatMap((image, index) =>
      image.fullPathImageURI
        ? [
            {
              url: original1688ImageUrl(image.fullPathImageURI),
              role: index === 0 ? ("main" as const) : ("gallery" as const),
            },
          ]
        : [],
    ),
    ...properties.flatMap((property, axisIndex) =>
      (property.value ?? []).flatMap((value, valueIndex) =>
        value.imageUrl
          ? [
              {
                url: original1688ImageUrl(value.imageUrl),
                role: "sku" as const,
                skcId: `${property.fid ?? axisIndex + 1}-${valueIndex + 1}`,
              },
            ]
          : [],
      ),
    ),
  ];
  const sellerCategory =
    attributes.find((attribute) => attribute.name === "产品类别")?.value
    ?? /(?:^|\n)产品类别\s*\n+([^\n]+)/.exec(pageText)?.[1]?.trim();
  const category = find1688LeafCategoryName(documents) ?? sellerCategory;
  const finalParameterIndex = attributes.findIndex(
    (attribute) => attribute.name === "适用人群",
  );
  const productAttributes = attributes.slice(
    0,
    finalParameterIndex >= 0 ? finalParameterIndex + 1 : attributes.length,
  );
  const sortedPrices = [...prices].sort((left, right) => Number(right) - Number(left));
  return {
    title: pageTitle.replace(/\s*-\s*阿里巴巴\s*$/, "").trim(),
    language: "zh-CN",
    ...(category ? { category } : {}),
    attributes: [
      ...(sellerCategory
      && !productAttributes.some((attribute) => attribute.name === "产品类别")
        ? [{ name: "产品类别", value: sellerCategory }]
        : []),
      ...productAttributes,
    ],
    variants: { axes, skus },
    offers: sortedPrices.length
      ? [{ amount: sortedPrices[0]!, currency: "CNY", executable: true }]
      : [],
    images,
  };
}

function extract1688SkuModels(value: unknown): unknown[] {
  if (typeof value !== "string") return [];
  const marker = /\\?"skuModel\\?"\s*:/g;
  const models: unknown[] = [];
  for (const match of value.matchAll(marker)) {
    const start = value.indexOf("{", (match.index ?? 0) + match[0].length);
    if (start < 0) continue;
    const end = balancedObjectEnd(value, start);
    if (end < 0) continue;
    const raw = value.slice(start, end + 1);
    try {
      models.push(JSON.parse(raw.replaceAll('\\"', '"')) as unknown);
    } catch {
      // Keep scanning the page: unrelated scripts may have a similarly named field.
    }
  }
  return models;
}

function extract1688ImageList(value: unknown): Array<{ fullPathImageURI?: string }> {
  if (typeof value !== "string") return [];
  const marker = /\\?"imageList\\?"\s*:/g;
  for (const match of value.matchAll(marker)) {
    const start = value.indexOf("[", (match.index ?? 0) + match[0].length);
    if (start < 0) continue;
    const end = balancedArrayEnd(value, start);
    if (end < 0) continue;
    try {
      const parsed = JSON.parse(value.slice(start, end + 1).replaceAll('\\"', '"')) as unknown;
      if (Array.isArray(parsed)) return parsed as Array<{ fullPathImageURI?: string }>;
    } catch {
      // Keep scanning the page: unrelated scripts may contain an invalid image list.
    }
  }
  return [];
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

function extract1688PackInfo(value: unknown): PackInfoEntry[] {
  if (typeof value === "string") {
    const embedded = extractEmbeddedPackInfo(value);
    return embedded.length ? embedded : parse1688PackInfoTable(value);
  }
  for (const document of jsonDocuments(value)) {
    const entries = packInfoEntries(document);
    if (entries.length) return entries;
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
      const parsed = JSON.parse(html.slice(start, end + 1).replaceAll('\\"', '"')) as unknown;
      const entries = Array.isArray(parsed) ? parsed.flatMap(packInfoEntry) : [];
      if (entries.length) return entries;
    } catch {
      // Keep scanning the page: unrelated scripts may contain an invalid list.
    }
  }
  return [];
}

function packInfoEntries(document: unknown): PackInfoEntry[] {
  if (!document || typeof document !== "object") return [];
  const entries = (document as { pieceWeightScaleInfo?: unknown }).pieceWeightScaleInfo;
  return Array.isArray(entries) ? entries.flatMap(packInfoEntry) : [];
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

export function rebuild1688PackageParameters<
  S extends StoredSkuVariant,
  A extends StoredVariantAxis,
>(input: {
  html: string;
  axes: A[];
  skus: S[];
}):
  | {
      package?: PackageParameters;
      skus: Array<S & { package?: PackageParameters }>;
    }
  | undefined {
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
        bySkuId.get(sku.sourceSkuId)
        || (selectionKey ? byLabels.get(selectionKey) : undefined);
      const parameters = entry ? packageParametersOf(entry) : undefined;
      return parameters ? { ...sku, package: parameters } : sku;
    }),
  };
}

function packInfoLabelKey(entry: PackInfoEntry): string | undefined {
  const labels = [entry.sku1, entry.sku2, entry.sku3].filter(
    (label): label is string => Boolean(label),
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
  const skuScoped = entries.some(
    (entry) => Boolean(entry.skuId) || Boolean(packInfoLabelKey(entry)),
  );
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
    } else if (character === '"') {
      quoted = true;
    } else if (character === "[") {
      depth += 1;
    } else if (character === "]" && --depth === 0) {
      return index;
    }
  }
  return -1;
}

function balancedObjectEnd(value: string, start: number): number {
  let depth = 0;
  for (let index = start; index < value.length; index += 1) {
    if (value[index] === "{") depth += 1;
    if (value[index] === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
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

async function loginRequired(page: Page): Promise<boolean> {
  const url = page.url().toLowerCase();
  if (/(?:login|signin|passport|member\/login)/.test(url)) return true;
  const [title, body] = await Promise.all([
    typeof page.title === "function" ? page.title().catch(() => "") : "",
    page.locator("body").innerText().catch(() => ""),
  ]);
  return /(?:请登录|登录后查看|验证码拦截|请完成.{0,12}验证|安全验证|滑动验证|滑块.{0,12}验证|拖动.{0,20}验证|通过验证以确保正常访问|访问异常|sign in to continue|verify your account)/.test(
    `${title}\n${body}`.toLowerCase(),
  );
}

async function connectionAuthenticated(
  page: Page,
  platform: SourcePlatform,
): Promise<boolean> {
  if (await loginRequired(page)) return false;
  const markers = authenticationMarkers[platform];
  const [cookies, markerCount] = await Promise.all([
    page.context().cookies(),
    page.locator(markers.selectors).count().catch(() => 0),
  ]);
  return markerCount > 0 || cookies.some((cookie) => markers.cookieNames.test(cookie.name));
}

function parseEmbeddedFixture(html: string): StructuredProductDocument | undefined {
  const match = /<script[^>]*data-collection-product[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  return match
    ? (JSON.parse(decodeHtml(match[1]!.trim())) as StructuredProductDocument)
    : undefined;
}

function parseJsonLdProduct(html: string): StructuredProductDocument | undefined {
  const scripts = [
    ...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi),
  ];
  for (const script of scripts) {
    try {
      const root = JSON.parse(decodeHtml(script[1]!.trim())) as unknown;
      const rootObj =
        root && typeof root === "object" && !Array.isArray(root)
          ? (root as Record<string, unknown>)
          : undefined;
      const graph =
        rootObj && Array.isArray(rootObj["@graph"])
          ? (rootObj["@graph"] as unknown[])
          : undefined;
      const candidates = Array.isArray(root) ? (root as unknown[]) : (graph ?? [root]);
      const product = candidates.find((value): value is Record<string, unknown> => {
        if (!value || typeof value !== "object") return false;
        const type = (value as Record<string, unknown>)["@type"];
        return type === "Product" || (Array.isArray(type) && type.includes("Product"));
      });
      if (!product?.name) continue;
      const rawImages = Array.isArray(product.image)
        ? (product.image as unknown[])
        : [product.image].filter(Boolean);
      const rawVideos = Array.isArray(product.video)
        ? (product.video as unknown[])
        : [product.video].filter(Boolean);
      const offersObj =
        product.offers && typeof product.offers === "object" && !Array.isArray(product.offers)
          ? (product.offers as Record<string, unknown>)
          : undefined;
      const rawOffers = Array.isArray(product.offers)
        ? (product.offers as unknown[])
        : offersObj && Array.isArray(offersObj.offers)
          ? (offersObj.offers as unknown[])
          : [product.offers].filter(Boolean);
      return {
        title: String(product.name),
        ...(product.sku ? { skcId: String(product.sku) } : {}),
        ...(product.category ? { category: String(product.category) } : {}),
        images: rawImages.flatMap((image) => {
          if (typeof image === "string") return image ? [{ url: image }] : [];
          if (!image || typeof image !== "object") return [];
          const rec = image as { url?: unknown; contentUrl?: unknown; skcId?: unknown };
          const url = typeof rec.url === "string" ? rec.url : typeof rec.contentUrl === "string" ? rec.contentUrl : undefined;
          return url
            ? [
                {
                  url,
                  ...(typeof rec.skcId === "string" && rec.skcId ? { skcId: rec.skcId } : {}),
                },
              ]
            : [];
        }),
        videos: rawVideos.flatMap((video) => {
          if (typeof video === "string") return video ? [{ url: video }] : [];
          if (!video || typeof video !== "object") return [];
          const rec = video as {
            url?: unknown;
            contentUrl?: unknown;
            embedUrl?: unknown;
            skcId?: unknown;
          };
          const url =
            typeof rec.contentUrl === "string"
              ? rec.contentUrl
              : typeof rec.url === "string"
                ? rec.url
                : typeof rec.embedUrl === "string"
                  ? rec.embedUrl
                  : undefined;
          return url
            ? [
                {
                  url,
                  ...(typeof rec.skcId === "string" && rec.skcId ? { skcId: rec.skcId } : {}),
                },
              ]
            : [];
        }),
        offers: rawOffers.flatMap((rawOffer) => {
          if (!rawOffer || typeof rawOffer !== "object") return [];
          const offer = rawOffer as Record<string, unknown>;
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
          ? product.additionalProperty.flatMap((rawProp) => {
              if (!rawProp || typeof rawProp !== "object") return [];
              const property = rawProp as Record<string, unknown>;
              return [{ name: String(property.name), value: String(property.value) }];
            })
          : [],
      };
    } catch {
      // A malformed JSON-LD block is ignored so the DOM fallback can run.
    }
  }
  return undefined;
}

function parseDomFallback(html: string, platform: SourcePlatform): StructuredProductDocument {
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
      ? [
          {
            sourceSkuId,
            enabled: enabled === "true",
            selections: [],
          },
        ]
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

export function parse1688AttributeTable(html: string): Array<{ name: string; value: string }> {
  const featureAttributes = extract1688FeatureAttributes(html);
  const table = htmlElementById(html, "productAttributes");
  const tableAttributes = [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].flatMap((row) => {
    const cells = [...row[1]!.matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)]
      .map((cell) => stripTags(decodeHtml(cell[1]!)).trim())
      .filter(Boolean);
    return Array.from({ length: Math.floor(cells.length / 2) }, (_, index) => ({
      name: cells[index * 2]!,
      value: cells[index * 2 + 1]!,
    }));
  });
  return merge1688Attributes(featureAttributes, tableAttributes);
}

function extract1688FeatureAttributes(html: string): Array<{ name: string; value: string }> {
  const marker = /\\?"(?:productFeatureList|featureAttributes)\\?"\s*:/g;
  const result: Array<{ name: string; value: string }> = [];
  for (const match of html.matchAll(marker)) {
    const start = html.indexOf("[", (match.index ?? 0) + match[0].length);
    if (start < 0) continue;
    const isEscaped = match[0].startsWith('\\"');
    const slice = isEscaped ? html.slice(start).replaceAll('\\"', '"') : html.slice(start);
    const end = balancedArrayEnd(slice, 0);
    if (end < 0) continue;
    const candidate = slice.slice(0, end + 1);
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (!Array.isArray(parsed)) continue;
      for (const entry of parsed) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as {
          name?: unknown;
          value?: unknown;
          values?: unknown;
        };
        const name = typeof record.name === "string" ? record.name.trim() : "";
        const value =
          typeof record.value === "string"
            ? record.value.trim()
            : Array.isArray(record.values)
              ? record.values
                  .map((item) => (typeof item === "string" ? item.trim() : ""))
                  .filter(Boolean)
                  .join(",")
              : "";
        if (name && value) result.push({ name, value });
      }
    } catch {
      // Ignore malformed embedded JSON snippets and keep scanning.
    }
  }
  return result;
}

function normalize1688AttributeName(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
}

function isPlaceholderAttributeValue(value: string): boolean {
  const trimmed = value.trim();
  return !trimmed || /^[,，/\\\-—_]+$/.test(trimmed);
}

function merge1688Attributes(
  ...groups: Array<Array<{ name: string; value: string }>>
): Array<{ name: string; value: string }> {
  const merged = new Map<string, { name: string; value: string }>();
  for (const group of groups) {
    for (const entry of group) {
      const name = entry.name.trim();
      const value = entry.value.trim();
      if (!name) continue;
      const key = normalize1688AttributeName(name);
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, { name, value });
        continue;
      }
      if (isPlaceholderAttributeValue(existing.value) && !isPlaceholderAttributeValue(value)) {
        merged.set(key, { name: existing.name, value });
      }
    }
  }
  return [...merged.values()];
}

async function load1688DetailImages(
  page: Page,
  pageHtml: string,
): Promise<StructuredProductDocument["images"]> {
  const detailUrl = /["']detailUrl["']\s*:\s*["']([^"']+)["']/i
    .exec(pageHtml)?.[1]
    ?.replaceAll("\\/", "/");
  if (!detailUrl) return [];
  try {
    const response = await page.request.get(detailUrl);
    if (!response.ok()) return [];
    const detailHtml = (await response.text()).replaceAll('\\"', '"');
    return parseDomImages(detailHtml, "1688", "detail");
  } catch {
    return [];
  }
}

function parseDomImages(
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
