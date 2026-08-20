import type { BrowserContext, Page } from "playwright-core";
import {
  SourceLoginRequiredError,
  type CapturedMediaCandidate,
  type CapturedProduct,
  type CollectionSourceAdapter,
  type SourcePlatform,
} from "./browser-session.js";
import { normalizeSourceUrl } from "./collection-url.js";

const parserVersions: Record<SourcePlatform, string> = {
  "1688": "1688-product-page-1.0.0",
  shein: "shein-product-page-1.0.0",
  aliexpress: "aliexpress-product-page-1.0.0",
};

const landingPages: Record<SourcePlatform, string> = {
  "1688": "https://www.1688.com/",
  shein: "https://us.shein.com/",
  aliexpress: "https://www.aliexpress.com/",
};

const authenticationMarkers: Record<
  SourcePlatform,
  { cookieNames: RegExp; selectors: string }
> = {
  "1688": {
    cookieNames: /^(?:cookie2|login|member_id|user_id|_nk_)$/i,
    selectors: '[class*="login-info"] [class*="user"], [class*="member"] [class*="avatar"], a[href*="logout"]',
  },
  shein: {
    cookieNames: /^(?:memberId|member_id|user_id|login_token)$/i,
    selectors: '[data-testid*="user-avatar"], [class*="user-avatar"], a[href*="logout"]',
  },
  aliexpress: {
    cookieNames: /^(?:member_id|user_id|login_token)$/i,
    selectors: '[data-role="user-account"], [class*="user-account"] [class*="avatar"], a[href*="logout"]',
  },
};

interface StructuredProductDocument {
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
  }>;
}

export function createSourceAdapters(): Record<
  SourcePlatform,
  CollectionSourceAdapter
> {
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
): Promise<CapturedProduct> {
  const normalized = normalizeSourceUrl(submittedUrl, "detail");
  if (!normalized || normalized.platform !== platform || !normalized.productId) {
    throw new Error("The captured page is not a supported product detail URL.");
  }
  const structured = parseEmbeddedFixture(html) ?? parseJsonLdProduct(html) ?? parseDomFallback(html);
  const mediaCandidates = await Promise.all(
    structured.images.slice(0, 24).map(async (image, index) => {
      const loaded = await loadMedia(image.url);
      const dimensions = readImageDimensions(loaded.body);
      return {
        url: image.url,
        logicalId: image.role === "main" || index === 0 ? "main" : mediaIdentity(image.url),
        role: image.role ?? (index === 0 ? "main" : "gallery"),
        width: dimensions.width,
        height: dimensions.height,
        mimeType: normalizeImageMimeType(loaded.mimeType, loaded.body),
        body: loaded.body,
      } satisfies CapturedMediaCandidate;
    }),
  );
  const offers = structured.offers ?? [];
  const variants =
    structured.variants ??
    (offers.some((offer) => offer.sku)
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
  const standardCategoryId =
    structured.standardCategoryId ??
    inferStandardCategory(
      [structured.title, structured.category, ...(structured.categoryPath ?? [])]
        .filter(Boolean)
        .join(" "),
    );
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
    variants,
    priceCandidates: offers.map((offer) => ({
      amount: offer.amount,
      currency: offer.currency,
      executable: offer.executable === true,
      ...(offer.discounted !== undefined ? { discounted: offer.discounted } : {}),
    })),
    mediaCandidates,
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
    connect: async (context) => {
      const page = await pageFor(context);
      await page.goto(landingPages[platform], { waitUntil: "domcontentloaded" });
      if (await connectionAuthenticated(page, platform)) return "connected";
      const deadline = Date.now() + Number(process.env.COLLECTION_LOGIN_WAIT_MS ?? 120_000);
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        if (await connectionAuthenticated(page, platform)) return "connected";
      }
      return "needs_login";
    },
    captureProduct: async (context, url) => {
      return withNewPage(context, async (page) => {
        await page.goto(url, { waitUntil: "domcontentloaded" });
        if (await loginRequired(page)) throw new SourceLoginRequiredError(platform);
        const finalUrl = page.url();
        return parseCapturedProductDocument(
          platform,
          finalUrl,
          await page.content(),
          async (mediaUrl) => {
            const response = await page.request.get(mediaUrl);
            if (!response.ok()) throw new Error(`Original media download failed with ${response.status()}.`);
            const mimeType = response.headers()["content-type"]?.split(";")[0];
            return {
              body: await response.body(),
              ...(mimeType ? { mimeType } : {}),
            };
          },
        );
      });
    },
    discoverProducts: async (context, url, cursor) => {
      return withNewPage(context, async (page) => {
        await page.goto(cursor ?? url, { waitUntil: "domcontentloaded" });
        if (await loginRequired(page)) throw new SourceLoginRequiredError(platform);
        const links = await page.locator("a[href]").evaluateAll((anchors) =>
          anchors.map((anchor) => (anchor as unknown as { href: string }).href),
        );
        const directProducts = [...new Set(links)]
          .filter((link) => normalizeSourceUrl(link, "detail")?.platform === platform);
        const next = await page.locator('a[rel="next"], a.next, a[class*="next"]').first();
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
    await page.close();
  }
}

function sameListScope(initialUrl: string, nextUrl: string): boolean {
  const initial = new URL(initialUrl);
  const next = new URL(nextUrl);
  const initialList = normalizeSourceUrl(initialUrl, "list");
  const nextList = normalizeSourceUrl(nextUrl, "list");
  if (
    !initialList ||
    !nextList ||
    initialList.platform !== nextList.platform ||
    initial.hostname !== next.hostname ||
    initial.pathname !== next.pathname
  ) {
    return false;
  }
  const paginationParameters = /^(?:page|pageNo|pageNum|pageno|cursor|offset|start)$/i;
  const identityParameters = (url: URL) => [...url.searchParams.entries()]
    .filter(([name]) => !paginationParameters.test(name))
    .sort(([leftName, leftValue], [rightName, rightValue]) =>
      leftName.localeCompare(rightName) || leftValue.localeCompare(rightValue),
    );
  return JSON.stringify(identityParameters(initial)) === JSON.stringify(identityParameters(next));
}

function mediaIdentity(input: string): string {
  const url = new URL(input);
  for (const parameter of ["w", "width", "h", "height", "resize", "quality", "q"]) {
    url.searchParams.delete(parameter);
  }
  return url.toString();
}

async function loginRequired(page: Page): Promise<boolean> {
  const url = page.url().toLowerCase();
  if (/(?:login|signin|passport|member\/login)/.test(url)) return true;
  const body = (await page.locator("body").innerText().catch(() => "")).toLowerCase();
  return /(?:请登录|登录后查看|sign in to continue|verify your account)/.test(body);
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
  return match ? (JSON.parse(decodeHtml(match[1]!.trim())) as StructuredProductDocument) : undefined;
}

function parseJsonLdProduct(html: string): StructuredProductDocument | undefined {
  const scripts = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const script of scripts) {
    try {
      const root = JSON.parse(decodeHtml(script[1]!.trim()));
      const candidates = Array.isArray(root) ? root : root["@graph"] ?? [root];
      const product = candidates.find((value: Record<string, unknown>) => {
        const type = value?.["@type"];
        return type === "Product" || Array.isArray(type) && type.includes("Product");
      });
      if (!product?.name) continue;
      const rawImages = Array.isArray(product.image) ? product.image : [product.image].filter(Boolean);
      const rawOffers = Array.isArray(product.offers)
        ? product.offers
        : product.offers?.offers ?? [product.offers].filter(Boolean);
      return {
        title: String(product.name),
        ...(product.category ? { category: String(product.category) } : {}),
        images: rawImages.map((image: string | { url?: string; contentUrl?: string }) => ({
          url: typeof image === "string" ? image : String(image.url ?? image.contentUrl),
        })),
        offers: rawOffers.flatMap((offer: Record<string, unknown>) => {
          const amount = typeof offer.price === "string" || typeof offer.price === "number"
            ? String(offer.price)
            : undefined;
          const currency = typeof offer.priceCurrency === "string" && offer.priceCurrency.trim()
            ? offer.priceCurrency.toUpperCase()
            : undefined;
          const executable = explicitAvailability(offer.availability);
          return amount && currency && executable !== undefined
            ? [{
                ...(offer.sku ? { sku: String(offer.sku) } : {}),
                amount,
                currency,
                executable,
              }]
            : [];
        }),
        attributes: Array.isArray(product.additionalProperty)
          ? product.additionalProperty.map((property: Record<string, unknown>) => ({
              name: String(property.name),
              value: String(property.value),
            }))
          : [],
      };
    } catch {
      // A malformed JSON-LD block is ignored so the DOM fallback can run.
    }
  }
  return undefined;
}

function parseDomFallback(html: string): StructuredProductDocument {
  const title =
    /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ??
    /<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)/i.exec(html)?.[1] ??
    "";
  const images = [...html.matchAll(/<img[^>]*(?:data-src|src)=["'](https?:\/\/[^"']+)["'][^>]*>/gi)]
    .map((match, index) => ({
      url: decodeHtml(match[1]!),
      role: (htmlAttribute(match[0], "data-collection-role") ?? (index === 0 ? "main" : "gallery")) as CapturedMediaCandidate["role"],
    }));
  const skuTags = [...html.matchAll(/<[^>]*data-collection-sku[^>]*>/gi)];
  const skus = skuTags.flatMap((match) => {
    const sourceSkuId = htmlAttribute(match[0], "data-sku-id");
    const enabled = htmlAttribute(match[0], "data-enabled");
    return sourceSkuId && enabled ? [{
      sourceSkuId,
      enabled: enabled === "true",
      selections: [],
    }] : [];
  });
  const attributes = [...html.matchAll(/<[^>]*data-collection-attribute[^>]*>/gi)]
    .flatMap((match) => {
      const name = htmlAttribute(match[0], "data-name");
      const value = htmlAttribute(match[0], "data-value");
      return name && value ? [{ name, value }] : [];
    });
  const price = htmlMetaContent(html, "price");
  const currency = htmlMetaContent(html, "priceCurrency");
  const availability = explicitAvailability(htmlMetaContent(html, "availability"));
  return {
    title: stripTags(decodeHtml(title)).trim(),
    images,
    attributes,
    variants: { axes: [], skus },
    offers: price && currency && availability !== undefined
      ? [{ amount: price, currency: currency.toUpperCase(), executable: availability }]
      : [],
  };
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

function inferStandardCategory(text: string): CapturedProduct["standardCategoryId"] | undefined {
  const normalized = text.toLowerCase();
  if (/(?:necklace|pendant|项链)/.test(normalized)) return "adult-fashion-jewelry.necklace";
  if (/(?:earring|ear stud|耳环|耳饰)/.test(normalized)) return "adult-fashion-jewelry.earring";
  if (/(?:bracelet|bangle|手链)/.test(normalized)) return "adult-fashion-jewelry.bracelet";
  if (/(?:ring|戒指)/.test(normalized) && !/(?:smart|智能|piercing|穿刺)/.test(normalized)) {
    return "adult-fashion-jewelry.ring";
  }
  return undefined;
}

function normalizeImageMimeType(
  declared: string | undefined,
  body: Uint8Array,
): CapturedMediaCandidate["mimeType"] {
  const detected =
    body[0] === 0x89 && body[1] === 0x50
      ? "image/png"
      : String.fromCharCode(...body.slice(8, 12)) === "WEBP"
        ? "image/webp"
        : body[0] === 0xff && body[1] === 0xd8
          ? "image/jpeg"
          : undefined;
  if (!detected) throw new Error("The original media has an unsupported content type.");
  if (
    declared &&
    ["image/png", "image/webp", "image/jpeg"].includes(declared) &&
    declared !== detected
  ) {
    throw new Error("The original media content does not match its declared MIME type.");
  }
  return detected;
}

function readImageDimensions(body: Uint8Array): { width: number; height: number } {
  if (body[0] === 0x89 && body[1] === 0x50 && body.length >= 24) {
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (body[0] === 0xff && body[1] === 0xd8) {
    for (let offset = 2; offset + 9 < body.length; ) {
      if (body[offset] !== 0xff) break;
      const marker = body[offset + 1]!;
      const length = (body[offset + 2]! << 8) + body[offset + 3]!;
      if (marker >= 0xc0 && marker <= 0xc3) {
        return {
          height: (body[offset + 5]! << 8) + body[offset + 6]!,
          width: (body[offset + 7]! << 8) + body[offset + 8]!,
        };
      }
      offset += 2 + length;
    }
  }
  if (String.fromCharCode(...body.slice(8, 12)) === "WEBP" && body.length >= 30) {
    const chunk = String.fromCharCode(...body.slice(12, 16));
    if (chunk === "VP8X") {
      return {
        width: 1 + body[24]! + (body[25]! << 8) + (body[26]! << 16),
        height: 1 + body[27]! + (body[28]! << 8) + (body[29]! << 16),
      };
    }
    if (chunk === "VP8L" && body[20] === 0x2f) {
      return {
        width: 1 + body[21]! + ((body[22]! & 0x3f) << 8),
        height: 1 + ((body[22]! & 0xc0) >> 6) + (body[23]! << 2) + ((body[24]! & 0x0f) << 10),
      };
    }
    if (chunk === "VP8 " && body[23] === 0x9d && body[24] === 0x01 && body[25] === 0x2a) {
      return {
        width: (body[26]! + (body[27]! << 8)) & 0x3fff,
        height: (body[28]! + (body[29]! << 8)) & 0x3fff,
      };
    }
  }
  throw new Error("The original media dimensions could not be verified.");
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
