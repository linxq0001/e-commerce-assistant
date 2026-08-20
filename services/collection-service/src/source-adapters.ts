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
      const dimensions =
        image.width && image.height
          ? { width: image.width, height: image.height }
          : readImageDimensions(loaded.body);
      return {
        url: image.url,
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
              enabled: offer.executable !== false,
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
      executable: offer.executable !== false,
      discounted: offer.discounted === true,
    })),
    mediaCandidates,
    rawEvidence: new TextEncoder().encode(html),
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
      const page = await pageFor(context);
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
    },
    discoverProducts: async (context, url, cursor) => {
      const page = await pageFor(context);
      await page.goto(cursor ?? url, { waitUntil: "domcontentloaded" });
      if (await loginRequired(page)) throw new SourceLoginRequiredError(platform);
      const links = await page.locator("a[href]").evaluateAll((anchors) =>
        anchors.map((anchor) => (anchor as unknown as { href: string }).href),
      );
      const directProducts = [...new Set(links)]
        .filter((link) => normalizeSourceUrl(link, "detail")?.platform === platform);
      const next = await page.locator('a[rel="next"], a.next, a[class*="next"]').first();
      const nextCursor = (await next.count()) ? await next.getAttribute("href") : null;
      return {
        productUrls: directProducts,
        ...(nextCursor ? { nextCursor: new URL(nextCursor, page.url()).toString() } : {}),
      };
    },
  };
}

async function pageFor(context: BrowserContext): Promise<Page> {
  return context.pages()[0] ?? context.newPage();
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
        offers: rawOffers.map((offer: Record<string, unknown>) => ({
          ...(offer.sku ? { sku: String(offer.sku) } : {}),
          amount: String(offer.price ?? offer.highPrice ?? offer.lowPrice ?? "0"),
          currency: String(offer.priceCurrency ?? "USD").toUpperCase(),
          executable: offer.availability !== "https://schema.org/OutOfStock",
          discounted: false,
        })),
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
  const images = [...html.matchAll(/<img[^>]*(?:data-src|src)=["'](https?:\/\/[^"']+)["']/gi)]
    .map((match) => ({ url: decodeHtml(match[1]!) }));
  return { title: stripTags(decodeHtml(title)).trim(), images };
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
  if (declared === "image/png" || declared === "image/webp" || declared === "image/jpeg") return declared;
  if (body[0] === 0x89 && body[1] === 0x50) return "image/png";
  if (String.fromCharCode(...body.slice(8, 12)) === "WEBP") return "image/webp";
  if (body[0] === 0xff && body[1] === 0xd8) return "image/jpeg";
  throw new Error("The original media has an unsupported content type.");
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
