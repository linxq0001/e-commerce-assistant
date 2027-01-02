import type { BrowserContext, Page } from "playwright-core";
import { SourceLoginRequiredError } from "./errors.js";
import { computeImageDHashViaPage } from "./image-dhash.js";
import { sheinImageUrls } from "./shein-image-urls.js";

export type SheinDiscoveryChannel = "keyword" | "new_arrivals" | "promotions" | "bestsellers";

export interface SheinSearchInput {
  keyword?: string;
  channel?: SheinDiscoveryChannel;
  category?: string;
  categoryUrl?: string;
  promoSlug?: string;
  categoryId?: string;
  sort?: "newest" | "recommend" | "bestselling";
  page?: number;
  limit?: number;
  forceCleanSession?: boolean;
}

export interface SheinSearchCompetitor {
  productId: string;
  goodsSn?: string;
  productRelationId?: string;
  platformCategoryId?: string;
  platformCategoryName?: string;
  canonicalUrl: string;
  title: string;
  priceUsd: number;
  retailPriceUsd?: number;
  discountPercent?: number;
  isPromotion?: boolean;
  priceSuspect?: boolean;
  channel?: SheinDiscoveryChannel;
  reviewCount: number;
  salesCount?: number | null;
  salesText?: string | null;
  listedAt?: string | null;
  mainImageUrl: string;
  imageDhash?: string | null;
  isNewArrival: boolean;
}

export const SHEIN_RISK_COOKIE_NAMES = new Set([
  "AT",
  "armorUuid",
  "smidV2",
  "sessionID_shein",
  "ndp_session_id",
]);

const SHEIN_CLOUDFLARE_COOKIE_NAMES = new Set(["cf_clearance", "__cf_bm"]);

export async function clearSheinRiskCookies(
  context: BrowserContext,
  includeCloudflare = false,
): Promise<void> {
  if (typeof context.cookies !== "function" || typeof context.clearCookies !== "function") {
    return;
  }
  const existing = await context.cookies();
  const kept = existing.filter((cookie) => {
    const domain = (cookie.domain ?? "").toLowerCase();
    const isShein = domain.includes("shein.com");
    if (!isShein) return true;
    if (SHEIN_RISK_COOKIE_NAMES.has(cookie.name)) return false;
    if (includeCloudflare && SHEIN_CLOUDFLARE_COOKIE_NAMES.has(cookie.name)) return false;
    return true;
  });
  await context.clearCookies();
  if (kept.length > 0 && typeof context.addCookies === "function") {
    await context.addCookies(kept);
  }
}

export function hasSheinPriceInconsistency(
  metaPriceUsd: number | null,
  displayPriceUsd: number | null,
): boolean {
  if (
    metaPriceUsd === null ||
    displayPriceUsd === null ||
    !Number.isFinite(metaPriceUsd) ||
    !Number.isFinite(displayPriceUsd) ||
    metaPriceUsd <= 0 ||
    displayPriceUsd <= 0
  ) {
    return false;
  }
  const diffRatio = Math.abs(metaPriceUsd - displayPriceUsd) / Math.min(metaPriceUsd, displayPriceUsd);
  return diffRatio > 0.002;
}

export function buildSheinSearchUrl(
  keyword: string,
  sort: "newest" | "recommend" = "newest",
  page = 1,
): string {
  const encodedSlug = encodeURIComponent(keyword.trim().replace(/\s+/g, "-"));
  const base = `https://us.shein.com/pdsearch/${encodedSlug}/`;
  const params = new URLSearchParams();
  params.set("sort", sort === "newest" ? "9" : "0");
  const boundedPage = Math.max(1, Math.min(20, Math.trunc(page)));
  if (boundedPage > 1) {
    params.set("page", String(boundedPage));
  }
  return `${base}?${params.toString()}`;
}

export function buildSheinDiscoveryUrl(input: SheinSearchInput): string {
  const channel = input.channel ?? "keyword";
  const page = Math.max(1, Math.min(20, Math.trunc(input.page ?? 1)));
  const rawCategory = input.category?.trim() || "women_shoes";
  const explicitUrl = input.categoryUrl?.trim();
  const explicitCategoryId = input.categoryId?.trim();
  const categoryBase = explicitUrl
    || (explicitCategoryId
      ? `https://us.shein.com/category-c-${encodeURIComponent(explicitCategoryId)}.html`
      : rawCategory === "women_apparel"
        ? "https://us.shein.com/Women-Clothing-c-2030.html"
        : rawCategory === "women_shoes"
          ? "https://us.shein.com/Shoes-c-1745.html"
          : rawCategory === "women_brooches"
            ? "https://us.shein.com/pdsearch/women-brooches/"
            : `https://us.shein.com/pdsearch/${encodeURIComponent(
                (input.keyword?.trim() || rawCategory).replace(/[_\s]+/g, "-"),
              )}/`);
  const promoSlug = input.promoSlug?.trim()
    || (rawCategory === "women_bags"
      ? "women-bags-sale"
      : rawCategory === "women_brooches"
        ? "women-brooches-sale"
        : rawCategory === "women_apparel"
          ? "women-clothing-sale"
          : rawCategory === "women_shoes"
            ? "women-shoes-sale"
            : `${rawCategory.replace(/[_\s]+/g, "-").toLowerCase()}-sale`);
  const separator = categoryBase.includes("?") ? "&" : "?";

  if (channel === "new_arrivals") {
    return `${categoryBase}${separator}sort=9&page=${page}`;
  }
  if (channel === "bestsellers") {
    return `${categoryBase}${separator}sort=7&page=${page}`;
  }
  if (channel === "promotions") {
    return `https://us.shein.com/pdsearch/${encodeURIComponent(promoSlug)}/?sort=7&page=${page}`;
  }
  return buildSheinSearchUrl(
    input.keyword ?? "",
    input.sort === "recommend" ? "recommend" : "newest",
    page,
  );
}

export function parseSheinSearchItemsFromPayload(
  rawItems: unknown,
  limit = 25,
  options?: { channel?: SheinDiscoveryChannel; category?: string },
): SheinSearchCompetitor[] {
  if (!Array.isArray(rawItems)) return [];
  const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  const seen = new Set<string>();
  const results: SheinSearchCompetitor[] = [];

  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const productId = cleanText(rec.goods_id ?? rec.goodsId ?? rec.productId ?? rec.id);
    const goodsSn = cleanText(rec.goods_sn ?? rec.goodsSn ?? rec.skc);
    const productRelationId = cleanText(
      rec.productRelationID ?? rec.productRelationId ?? rec.product_relation_id ?? rec.spu,
    );
    const platformCategoryId = cleanText(
      rec.cat_id ?? rec.catId ?? rec.category_id ?? rec.categoryId,
    );
    const platformCategoryName = cleanText(
      rec.cate_name ?? rec.category_name ?? rec.cat_name ?? rec.categoryName,
    );
    const title = cleanText(rec.goods_name ?? rec.goodsName ?? rec.title ?? rec.name);
    const rawUrl = cleanText(
      rec.goods_url_name
        ? `https://us.shein.com/${String(rec.goods_url_name).replace(/^\/+/, "")}-p-${productId}.html`
        : (rec.detail_url ?? rec.canonicalUrl ?? rec.url ?? rec.href),
    );
    const canonicalUrl = normalizeSheinProductUrl(rawUrl, productId);
    const priceUsd = parseUsdNumber(
      rec.salePrice && typeof rec.salePrice === "object"
        ? (rec.salePrice as Record<string, unknown>).usdAmount ?? (rec.salePrice as Record<string, unknown>).amount
        : rec.priceUsd ?? rec.sale_price ?? rec.price,
    );
    const metaPriceUsd = parseUsdNumber(rec.meta_price ?? rec.metaPriceUsd);
    const priceSuspect =
      Boolean(rec.priceSuspect) || hasSheinPriceInconsistency(metaPriceUsd, priceUsd);
    const retailPriceUsd = parseUsdNumber(
      rec.retailPrice && typeof rec.retailPrice === "object"
        ? (rec.retailPrice as Record<string, unknown>).usdAmount ?? (rec.retailPrice as Record<string, unknown>).amount
        : rec.retailPriceUsd ?? rec.retail_price ?? rec.originalPrice,
    );
    const rawDiscount = parseDiscountPercent(
      rec.unit_discount ?? rec.discount ?? rec.discountPercent ?? rec.discount_rate,
    );
    const computedDiscount =
      priceUsd !== null && retailPriceUsd !== null && retailPriceUsd > priceUsd
        ? Math.round((1 - priceUsd / retailPriceUsd) * 100)
        : undefined;
    const discountPercent = rawDiscount ?? (computedDiscount && computedDiscount > 0 ? computedDiscount : undefined);
    const isPromotion =
      Boolean(rec.isPromotion ?? rec.is_promotion) ||
      (discountPercent !== undefined && discountPercent > 0) ||
      (priceUsd !== null && retailPriceUsd !== null && retailPriceUsd > priceUsd);
    const reviewCount = parseReviewCount(
      rec.comment_num ?? rec.commentNum ?? rec.reviewCount ?? rec.reviews,
    );
    const rawSales =
      rec.sales_num ??
      rec.salesNum ??
      rec.sold_num ??
      rec.soldNum ??
      rec.salesCount ??
      rec.soldCount ??
      rec.sold ??
      rec.sales ??
      rec.salesVolume ??
      rec.sale_num ??
      rec.salesText;
    const salesCount = parseSheinSalesCount(rawSales);
    const salesText = typeof rawSales === "string" ? cleanText(rawSales) : "";
    const rawListedAt =
      rec.add_time ??
      rec.addTime ??
      rec.on_sale_time ??
      rec.onSaleTime ??
      rec.online_time ??
      rec.onlineTime ??
      rec.listedAt ??
      rec.listed_at ??
      rec.create_time ??
      rec.createTime ??
      rec.publish_time ??
      rec.publishTime ??
      rec.new_time;
    const listedAt = parseSheinListedAt(rawListedAt);
    const mainImageUrl = [rec.goods_img, rec.goodsImg, rec.mainImageUrl, rec.image, rec.img]
      .map(normalizeImageUrl).find(Boolean);
    const isNewArrival = Boolean(
      rec.is_new ?? rec.isNew ?? rec.isNewArrival ?? rec.newArrival ?? false,
    );
    if (!productId || !canonicalUrl || !title || !mainImageUrl || (options?.category !== "women_shoes" && (priceUsd === null || priceUsd <= 0))) {
      continue;
    }
    if (seen.has(productId)) continue;
    seen.add(productId);
    results.push({
      productId,
      ...(goodsSn ? { goodsSn } : {}),
      ...(productRelationId ? { productRelationId } : {}),
      ...(platformCategoryId ? { platformCategoryId } : {}),
      ...(platformCategoryName ? { platformCategoryName } : {}),
      canonicalUrl,
      title,
      priceUsd: priceUsd ?? 0,
      ...(retailPriceUsd !== null && priceUsd !== null && retailPriceUsd > priceUsd ? { retailPriceUsd } : {}),
      ...(discountPercent !== undefined && discountPercent > 0 ? { discountPercent } : {}),
      ...(isPromotion ? { isPromotion: true } : {}),
      ...(priceSuspect ? { priceSuspect: true } : {}),
      ...(options?.channel ? { channel: options.channel } : {}),
      reviewCount,
      ...(salesCount !== null ? { salesCount } : {}),
      ...(salesText ? { salesText } : {}),
      ...(listedAt ? { listedAt } : {}),
      mainImageUrl,
      isNewArrival,
    });
    if (results.length >= boundedLimit) break;
  }
  return results;
}

export async function searchSheinCompetitors(
  context: BrowserContext,
  input: SheinSearchInput,
): Promise<SheinSearchCompetitor[]> {
  const channel = input.channel ?? "keyword";
  const keyword = (input.keyword ?? "").trim();
  if (channel === "keyword" && !keyword) return [];
  const limit = Math.max(1, Math.min(100, Math.trunc(input.limit ?? 25)));
  const targetUrl = buildSheinDiscoveryUrl({ ...input, keyword, channel });

  if (input.forceCleanSession) {
    await clearSheinRiskCookies(context, true);
  }
  const page = await context.newPage();
  try {
    try {
      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    } catch (error) {
      if (!(error instanceof Error) || !/Timeout|ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_TIMED_OUT/.test(error.message)) {
        throw error;
      }
      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    }
    await page.waitForTimeout(1500);
    if (await isSheinAuthOrChallengePage(page)) {
      await clearSheinRiskCookies(context, false);
      throw new SourceLoginRequiredError("shein", page.url() || targetUrl);
    }

    const extracted = await page.evaluate(`(() => {
      const gbRaw = window.gbRawData;
      const results = gbRaw?.results;
      const embedded =
        results?.bffProductsInfo?.products ??
        results?.goods ??
        window.gbProductList?.goods ??
        window.__INITIAL_STATE__?.goods;
      if (Array.isArray(embedded) && embedded.length > 0) {
        return embedded;
      }

      const detailIdMatch = location.href.match(/-p-(\\d+)\\.html/);
      if (detailIdMatch) {
        const detail =
          gbRaw?.productIntroData?.detail ??
          window.productIntroData?.detail ??
          window.gbProductDetail?.detail ??
          window.gbProductDetail;
        let ldProduct = null;
        for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
          try {
            const parsed = JSON.parse(script.textContent || "");
            if (parsed && parsed["@type"] === "Product") {
              ldProduct = parsed;
              break;
            }
          } catch {}
        }
        const detailPrice =
          detail?.salePrice?.usdAmount ??
          detail?.salePrice?.amount ??
          detail?.retailPrice?.usdAmount ??
          ldProduct?.offers?.price ??
          document.querySelector(".product-intro__head-price .from, [class*='price-origin'], [class*='head-price']")?.textContent ??
          "";
        const detailTitle =
          detail?.goods_name ??
          detail?.goodsName ??
          ldProduct?.name ??
          document.querySelector("h1.product-intro__head-name, h1")?.textContent ??
          "";
        const detailImage =
          detail?.goods_img ??
          detail?.goodsImg ??
          (Array.isArray(ldProduct?.image) ? ldProduct.image[0] : ldProduct?.image) ??
          document.querySelector(".product-intro__main img, img[src*='ltwebstatic']")?.getAttribute("src") ??
          "";
        const detailMetaPrice =
          document.querySelector('meta[property="product:price:amount"]')?.getAttribute("content") ?? "";
        if (detailPrice && detailTitle && detailImage) {
          return [{
            goods_id: detail?.goods_id ?? detailIdMatch[1],
            goods_sn: detail?.goods_sn ?? detail?.goodsSn ?? ldProduct?.sku ?? "",
            productRelationID: detail?.productRelationID ?? detail?.spu ?? "",
            goods_name: detailTitle,
            detail_url: location.href,
            salePrice: { usdAmount: detailPrice },
            ...(detailMetaPrice ? { meta_price: detailMetaPrice } : {}),
            retailPrice: detail?.retailPrice ? { usdAmount: detail.retailPrice.usdAmount ?? detail.retailPrice.amount } : undefined,
            comment_num: detail?.comment_num ?? ldProduct?.aggregateRating?.reviewCount ?? 0,
            sales_num: detail?.sales_num ?? detail?.sold_num ?? detail?.salesNum ?? detail?.salesCount ?? detail?.sold ?? undefined,
            add_time: detail?.add_time ?? detail?.on_sale_time ?? detail?.online_time ?? detail?.create_time ?? undefined,
            goods_img: detailImage,
          }];
        }
      }

      const cards = Array.from(
        document.querySelectorAll(".bs-product-card, section.product-card, div.S-product-item, [data-goods-id], article.product-card"),
      );
      return cards.map((card) => {
        const link = card.querySelector("a[href*='-p-']");
        const href = link?.getAttribute("href") ?? "";
        const idMatch = href.match(/-p-(\\d+)/) ?? card.getAttribute("data-goods-id")?.match(/(\\d+)/);
        const productId = idMatch?.[1] ?? "";
        const img = link?.querySelector("img") ?? card.querySelector("img");
        const cropEl = card.querySelector(".crop-image-container[data-before-crop-src]");
        const image =
          [cropEl?.getAttribute("data-before-crop-src"), img?.getAttribute("data-original"),
            img?.getAttribute("data-src"), img?.currentSrc, img?.getAttribute("src")]
            .find((url) => /^(?:https?:)?\\/\\//i.test(url || "")) ||
          "";
        const titleEl = card.querySelector(".bs-product-card__goods-title-container a, .product-card__goods-title-container, .S-product-item__name, a[title]");
        const title = titleEl?.getAttribute("title") || titleEl?.textContent || img?.getAttribute("alt") || "";
        const priceEl = card.querySelector(".bs-product-card__prices-info, .product-card__prices-info, .S-product-item__price, [aria-label*='$']");
        const priceText = priceEl?.textContent || "";
        const retailPriceEl = card.querySelector(".bs-product-card__retail-price, .product-card__retail-price, .S-product-item__retail-price, del, [class*='retail-price'], [class*='original-price']");
        const retailPriceText = retailPriceEl?.textContent || "";
        const discountEl = card.querySelector(".bs-product-card__discount, .product-card__discount, .S-product-item__discount, [class*='discount'], [class*='sale-tag']");
        const discountText = discountEl?.textContent || "";
        const reviewEl = card.querySelector(".bs-product-card__review-num, .product-card__review-num, .S-product-item__comment, [class*='comment'], [class*='review']");
        const reviewText = reviewEl?.textContent || "0";
        const salesEl = card.querySelector("[class*='sold'], [class*='sales'], [class*='sell-point'], .product-card__sales, .bs-product-card__sales");
        const rawSalesAttr =
          card.getAttribute("data-sales-count") || card.getAttribute("data-sold-count") || salesEl?.textContent || "";
        const listedAt = card.getAttribute("data-listed-at") || card.getAttribute("data-on-sale-time") ||
          card.querySelector("time[data-listed-at]")?.getAttribute("datetime") || undefined;
        const matchedSalesFromCard = (card.textContent || "").match(
          /\\b\\d+(?:[.,]\\d+)?\\s*[kKwW]?\\+?\\s*sold(?:\\s+recently)?\\b|(?:已售|月销|销量)\\s*\\d+(?:\\.\\d+)?\\s*[万wWkK]?\\+?/i,
        )?.[0] || "";
        const salesText = /\\d/.test(rawSalesAttr) ? rawSalesAttr.trim() : matchedSalesFromCard;
        const newBadge = card.querySelector("[class*='new'], [data-tag*='new']");
        const isPromotion = Boolean(discountEl) || /-\\d+%|\\bsale\\b|\\bflash\\b|\\bdeal\\b/i.test(discountText || card.textContent || "");
        return {
          productId,
          url: href,
          title,
          price: priceText,
          retailPrice: retailPriceText,
          discount: discountText,
          isPromotion,
          reviews: reviewText,
          salesText,
          listedAt,
          image,
          isNewArrival: Boolean(newBadge),
        };
      });
    })()`);

    const parsedRaw = parseSheinSearchItemsFromPayload(
      extracted,
      channel === "promotions" ? Math.min(100, limit * 2) : limit,
      { channel, ...(input.category ? { category: input.category } : {}) },
    );
    const parsed = channel === "promotions" && parsedRaw.some((item) => item.isPromotion)
      ? parsedRaw.filter((item) => item.isPromotion).slice(0, limit)
      : parsedRaw.slice(0, limit);
    return await mapWithConcurrency(parsed, 5, async (item) => {
      for (const mainImageUrl of sheinImageUrls(item.mainImageUrl)) {
        const imageDhash = await computeImageDHashViaPage(page, mainImageUrl);
        if (imageDhash) return { ...item, imageDhash };
      }
      return { ...item, imageDhash: null };
    });
  } finally {
    await page.close().catch(() => undefined);
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index]!, index);
      }
    }),
  );
  return results;
}

async function isSheinAuthOrChallengePage(page: Page): Promise<boolean> {
  const currentUrl = page.url().toLowerCase();
  if (
    currentUrl.includes("/user/auth/login") ||
    currentUrl.includes("risk/challenge") ||
    currentUrl.includes("captcha")
  ) {
    return true;
  }
  const text = await page.locator("body").innerText().catch(() => "");
  return /verify you are human|security verification|please complete the captcha|人机验证|滑动验证|安全验证/i.test(
    text.slice(0, 2000),
  );
}

function normalizeSheinProductUrl(rawUrl: string, productId: string): string {
  if (!rawUrl && !productId) return "";
  try {
    const url = rawUrl.startsWith("http")
      ? new URL(rawUrl)
      : new URL(rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`, "https://us.shein.com");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return productId ? `https://us.shein.com/product-p-${productId}.html` : "";
  }
}

function normalizeImageUrl(raw: unknown): string {
  const text = cleanText(raw);
  if (!text) return "";
  if (text.startsWith("//")) return `https:${text}`;
  return /^https?:\/\//i.test(text) ? text : "";
}

function parseUsdNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const match = cleanText(raw).replace(/,/g, "").match(/\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

function parseDiscountPercent(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const val = raw > 0 && raw < 1 ? Math.round(raw * 100) : Math.round(Math.abs(raw));
    return val > 0 && val < 100 ? val : undefined;
  }
  const text = cleanText(raw);
  if (!text) return undefined;
  const match = text.match(/-?\s*(\d{1,2})\s*%?/);
  if (!match) return undefined;
  const val = Number(match[1]);
  return Number.isFinite(val) && val > 0 && val < 100 ? val : undefined;
}

function parseReviewCount(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.max(0, Math.trunc(raw));
  const text = cleanText(raw).toLowerCase();
  if (!text) return 0;
  const kMatch = text.match(/(\d+(?:\.\d+)?)\s*k/);
  if (kMatch) return Math.round(Number(kMatch[1]) * 1000);
  const digits = text.match(/\d+/);
  return digits ? Math.max(0, Number(digits[0])) : 0;
}

export function parseSheinSalesCount(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : null;
  }
  const text = cleanText(raw).replace(/,/g, "");
  if (!text) return null;
  const match = text.match(/(\d+(?:\.\d+)?)\s*(k|w|万)?/i);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  const unit = match[2]?.toLowerCase();
  const multiplier = unit === "k" ? 1000 : unit === "w" || unit === "万" ? 10_000 : 1;
  return Math.round(num * multiplier);
}

export function parseSheinListedAt(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const minMs = Date.UTC(2015, 0, 1);
  const maxMs = Date.now() + 7 * 24 * 60 * 60 * 1000;
  let ms: number | null = null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    ms = raw >= 1e12 ? raw : raw >= 1e9 ? raw * 1000 : null;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d{10,13}$/.test(trimmed)) {
      const num = Number(trimmed);
      ms = trimmed.length >= 13 ? num : num * 1000;
    } else {
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed)) ms = parsed;
    }
  }
  if (ms === null || !Number.isFinite(ms) || ms < minMs || ms > maxMs) return null;
  return new Date(ms).toISOString();
}

function cleanText(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}
