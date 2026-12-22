import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AsyncServiceDatabase } from "@commerce/service-runtime";
import type { BrowserContext, Page } from "playwright-core";
import { extractPackageParameters, type PackageParameters } from "./package-parameters.js";
import { sheinImageUrls } from "./shein-image-urls.js";
import {
  SourceLoginRequiredError,
  type CapturedProduct,
  type CollectionSourceAdapter,
} from "./browser-session.js";

export const WOMEN_SHOES_CORE_SIZES = ["36", "37", "38", "39", "40"] as const;
export const ALIBABA_DETAIL_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const ALIBABA_IMAGE_SEARCH_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export interface CoreSizeConfig {
  coreSizes?: readonly string[];
  sizePattern?: string;
}

export interface CoreSizeCoverage {
  covered: number;
  total: number;
  missingSizes: string[];
}

export interface AlibabaImageSearchInput {
  imageUrl: string;
  limit?: number;
  enrichDetails?: boolean;
  maxDetailEnrich?: number;
  sizeConfig?: CoreSizeConfig;
  bypassCache?: boolean;
}

export interface AlibabaSupplierCandidate {
  productId: string;
  canonicalUrl: string;
  title: string;
  mainImageUrl: string;
  supplierPriceCny: number;
  shippingCostCny: number | null;
  weightKg: number | null;
  packageDimensionsCm?: NonNullable<PackageParameters["dimensionsCm"]>;
  moq: number | null;
  salesHint: string | null;
  availableSizes: string[];
  coreSizeCoverage: CoreSizeCoverage;
  warnings?: string[];
  detailAuthBlocked?: boolean;
  authRecoveryUrl?: string;
}

export interface SearchCardHint {
  url: string;
  offerId?: string;
  title?: string;
  mainImageUrl?: string;
  freeShipping?: boolean;
  shippingCostCny?: number | null;
  moq?: number | null;
  salesHint?: string | null;
  priceCny?: number | null;
}

export function extractCoreSizeCoverage(
  availableSizes: readonly string[],
  coreSizes: readonly string[] = WOMEN_SHOES_CORE_SIZES,
): CoreSizeCoverage {
  if (coreSizes.length === 0) {
    return { covered: 0, total: 0, missingSizes: [] };
  }
  const normalized = availableSizes.map((s) => s.toUpperCase().trim());
  const missingSizes: string[] = [];
  for (const core of coreSizes) {
    const cleanCore = core.toUpperCase().trim();
    const isNumericShoeSize = /^\d+$/.test(cleanCore);
    const matched = normalized.some((size) => {
      if (isNumericShoeSize) {
        const match = size.match(/(?:CN|EU|码)?\s*(\d{2})(?:\b|[^\d])/i);
        if (match?.[1] === cleanCore) return true;
        return size === cleanCore;
      }
      const escaped = cleanCore.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const tokenRegex = new RegExp(`(?:^|[^A-Z0-9])${escaped}(?:码|[^A-Z0-9]|$)`, "i");
      return tokenRegex.test(size);
    });
    if (!matched) {
      missingSizes.push(isNumericShoeSize ? `CN${cleanCore}` : cleanCore);
    }
  }
  return {
    covered: coreSizes.length - missingSizes.length,
    total: coreSizes.length,
    missingSizes,
  };
}

export function extractCoreShoeSizeCoverage(availableSizes: readonly string[]): CoreSizeCoverage {
  return extractCoreSizeCoverage(availableSizes, WOMEN_SHOES_CORE_SIZES);
}

function extractSalesHint(text: string): string | null {
  const sold = text.match(/(?:已售|月销|销量|成交)\s*[\d,.]+\+?万?\+?\s*[件双笔元]?/);
  if (sold) return sold[0].trim();
  return text.match(/[\d,.]+\+?万?\+?\s*[件双笔](?!\s*起批)/)?.[0]
    ?? text.match(/回头率\s*\d+%/)?.[0] ?? null;
}

export function parse1688SearchCandidateLinks(
  rawCards: unknown,
  limit = 5,
): SearchCardHint[] {
  if (!Array.isArray(rawCards)) return [];
  const bounded = Math.max(1, Math.min(20, Math.trunc(limit)));
  const seen = new Set<string>();
  const hints: SearchCardHint[] = [];
  for (const item of rawCards) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawUrl = String(rec.url ?? rec.href ?? "").trim();
    const rawOfferId = String(rec.offerId ?? "").trim();
    const offerId =
      rawUrl.match(/detail\.1688\.com\/offer\/(\d+)\.html/i)?.[1] ??
      rawUrl.match(/[?&]offerId=(\d+)/i)?.[1] ??
      (/^\d+$/.test(rawOfferId) ? rawOfferId : undefined);
    if (!offerId) continue;
    const canonical = `https://detail.1688.com/offer/${offerId}.html`;
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    const moqNum = Number(rec.moq);
    const priceNum = Number(rec.priceCny);
    const rawImg = String(rec.mainImageUrl ?? rec.imageUrl ?? rec.img ?? "").trim();
    const mainImageUrl = rawImg.startsWith("//")
      ? `https:${rawImg}`
      : /^https?:\/\//i.test(rawImg)
        ? rawImg
        : "";
    const rawShipping = rec.shippingCostCny === null || rec.shippingCostCny === undefined
      ? Number.NaN
      : Number(rec.shippingCostCny);
    hints.push({
      url: canonical,
      offerId,
      ...(typeof rec.title === "string" && rec.title.trim() ? { title: rec.title.trim() } : {}),
      ...(mainImageUrl ? { mainImageUrl } : {}),
      ...(typeof rec.freeShipping === "boolean" ? { freeShipping: rec.freeShipping } : {}),
      ...(Number.isFinite(rawShipping) && rawShipping >= 0 && rawShipping <= 100
        ? { shippingCostCny: rawShipping }
        : {}),
      moq: Number.isFinite(moqNum) && moqNum >= 1 ? Math.trunc(moqNum) : null,
      salesHint: typeof rec.salesHint === "string" && rec.salesHint.trim() ? rec.salesHint.trim() : extractSalesHint(String(rec.cardText ?? "")),
      priceCny: Number.isFinite(priceNum) && priceNum > 0 ? priceNum : null,
    });
    if (hints.length >= bounded) break;
  }
  return hints;
}

export function build1688CandidateFromSearchCard(
  hint: SearchCardHint,
  sizeConfig?: CoreSizeConfig,
): AlibabaSupplierCandidate | null {
  const offerId =
    (typeof hint.offerId === "string" && /^\d+$/.test(hint.offerId.trim()) ? hint.offerId.trim() : undefined) ??
    hint.url.match(/detail\.1688\.com\/offer\/(\d+)\.html/i)?.[1];
  if (!offerId) return null;
  if (hint.priceCny === null || hint.priceCny === undefined || !Number.isFinite(hint.priceCny) || hint.priceCny <= 0) {
    return null;
  }
  const canonicalUrl = `https://detail.1688.com/offer/${offerId}.html`;
  const shippingCostCny =
    typeof hint.shippingCostCny === "number" && Number.isFinite(hint.shippingCostCny) && hint.shippingCostCny >= 0
      ? hint.shippingCostCny
      : hint.freeShipping
        ? 0
        : null;
  const targetSizes = sizeConfig?.coreSizes ?? WOMEN_SHOES_CORE_SIZES;
  return {
    productId: offerId,
    canonicalUrl,
    title: hint.title?.trim() || offerId,
    mainImageUrl: hint.mainImageUrl ?? "",
    supplierPriceCny: Number(hint.priceCny),
    shippingCostCny,
    weightKg: null,
    moq: hint.moq ?? null,
    salesHint: hint.salesHint ?? null,
    availableSizes: [],
    coreSizeCoverage: extractCoreSizeCoverage([], targetSizes),
  };
}

export function extract1688SupplierDetailsFromProduct(
  captured: CapturedProduct,
  hint?: SearchCardHint,
  sizeConfig?: CoreSizeConfig,
): AlibabaSupplierCandidate | null {
  const executablePrices = captured.priceCandidates
    .filter((candidate) => candidate.executable)
    .map((candidate) => Number(candidate.amount))
    .filter((amount) => Number.isFinite(amount) && amount > 0);
  const allPrices = captured.priceCandidates
    .map((candidate) => Number(candidate.amount))
    .filter((amount) => Number.isFinite(amount) && amount > 0);
  const supplierPriceCny = executablePrices.length > 0
    ? Math.max(...executablePrices)
    : allPrices.length > 0
      ? Math.max(...allPrices)
      : (hint?.priceCny ?? null);
  if (supplierPriceCny === null || supplierPriceCny <= 0) return null;

  const packageDimensionsCm = captured.package?.dimensionsCm;
  const weightGrams = captured.package?.weightGrams
    ?? captured.variants.skus.find((sku) => sku.package?.weightGrams)?.package?.weightGrams
    ?? null;
  const weightKg = weightGrams && weightGrams > 0
    ? Number((weightGrams / 1000).toFixed(3))
    : null;

  const rawHtml = Buffer.from(captured.rawEvidence).toString("utf8");
  const shippingCostCny = extractDomesticShippingCny(rawHtml);
  const moq = hint?.moq ?? extractMoqFromHtml(rawHtml);

  const sizeAxis = captured.variants.axes.find((axis) =>
    axis.code === "size" || /尺码|鞋码|码数|size/i.test(axis.name ?? ""),
  );
  const availableSizes = sizeAxis ? sizeAxis.values.map((v) => v.label) : [];
  const coreSizeCoverage = extractCoreSizeCoverage(
    availableSizes,
    sizeConfig?.coreSizes ?? WOMEN_SHOES_CORE_SIZES,
  );
  const mainImageUrl =
    captured.mediaCandidates.find((media) => media.role === "main")?.url ??
    captured.mediaCandidates[0]?.url ??
    "";

  return {
    productId: captured.productId,
    canonicalUrl: captured.canonicalUrl,
    title: captured.title.text || hint?.title || captured.productId,
    mainImageUrl,
    supplierPriceCny,
    shippingCostCny,
    weightKg,
    ...(packageDimensionsCm ? { packageDimensionsCm } : {}),
    moq,
    salesHint: hint?.salesHint ?? null,
    availableSizes,
    coreSizeCoverage,
  };
}

export class CompetitorImageUnavailableError extends Error {
  constructor() {
    super("竞品原图和备用图片均无法下载，请更新竞品图片后重试。");
  }
}

function sniffImageContentType(bytes: Buffer): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (
    bytes.length >= 6 &&
    (bytes.subarray(0, 6).toString("ascii") === "GIF87a" ||
      bytes.subarray(0, 6).toString("ascii") === "GIF89a")
  ) {
    return "image/gif";
  }
  return null;
}

async function downloadSearchImage(page: Page, inputUrl: string) {
  let lastTransientError: string | null = null;
  for (const imageUrl of sheinImageUrls(inputUrl)) {
    try {
      const response = await page.request.get(imageUrl, { timeout: 12_000, maxRetries: 1 });
      if (!response.ok()) {
        const status = response.status();
        if (status >= 500 || status === 429 || status === 408) {
          lastTransientError = `HTTP ${status}`;
        }
        continue;
      }
      const headerContentType = response.headers()["content-type"]?.split(";")[0]?.trim().toLowerCase() ?? "";
      const bytes = await response.body();
      if (bytes.length === 0) continue;
      const contentType = headerContentType.startsWith("image/")
        ? headerContentType
        : (!headerContentType || headerContentType === "application/octet-stream")
          ? sniffImageContentType(bytes)
          : null;
      if (contentType) return { bytes, contentType };
    } catch (error) {
      // A missing or temporarily unavailable original may still have a usable thumbnail,
      // but preserve transport/TLS/timeout errors instead of misclassifying them as bad images.
      lastTransientError = error instanceof Error && error.message.trim()
        ? error.message.trim()
        : "network error";
    }
  }
  if (lastTransientError) {
    throw new Error(`下载竞品图片网络异常（请检查代理或图床连接）：${lastTransientError}`);
  }
  throw new CompetitorImageUnavailableError();
}

export async function search1688ByImage(
  context: BrowserContext,
  _adapter: CollectionSourceAdapter,
  input: AlibabaImageSearchInput,
  options?: { database?: AsyncServiceDatabase; now?: Date },
): Promise<AlibabaSupplierCandidate[]> {
  const limit = Math.max(1, Math.min(20, Math.trunc(input.limit ?? 5)));
  const tempDir = await mkdtemp(join(tmpdir(), "1688-img-search-"));
  const page = await context.newPage();
  let resultPage: Page = page;
  try {
    const { bytes, contentType } = await downloadSearchImage(page, input.imageUrl);
    const ext = contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";
    const imagePath = join(tempDir, `seed.${ext}`);
    await writeFile(imagePath, bytes);

    await page.goto("https://air.1688.com/kapp/1688-search/pc-image-search/", {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    await page.waitForTimeout(1000);
    if (await is1688AuthOrCaptchaPage(page)) {
      throw new SourceLoginRequiredError("1688", page.url());
    }

    // 直达 1688 以图搜款应用页，消除已登录态与未登录态首页 DOM 差异
    const fileInput = page
      .locator("input[type='file'].image-file-reader-wrapper, input[type='file'][accept*='jpg']")
      .first();
    try {
      await fileInput.waitFor({ state: "attached", timeout: 15_000 });
    } catch (error) {
      if (await is1688AuthOrCaptchaPage(page)) {
        throw new SourceLoginRequiredError("1688", page.url());
      }
      throw error;
    }
    await fileInput.setInputFiles(imagePath);

    const searchPicTrigger = page.getByText("搜索图片", { exact: true }).first();
    await searchPicTrigger.waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
    const newPagePromise = context.waitForEvent("page", { timeout: 15_000 }).catch(() => null);
    const samePageResultPromise = page
      .locator(".searchOffer, a[href*='offerId='], a[href*='detail.1688.com/offer/']")
      .first()
      .waitFor({ state: "attached", timeout: 15_000 })
      .then(() => null)
      .catch(() => null);
    if (await searchPicTrigger.isVisible().catch(() => false)) {
      await searchPicTrigger.click();
    }
    const openedPage = await Promise.race([newPagePromise, samePageResultPromise]);
    if (openedPage) {
      resultPage = openedPage;
    }

    await resultPage.waitForLoadState("domcontentloaded").catch(() => undefined);
    await resultPage
      .locator(".searchOffer, a[href*='offerId='], a[href*='detail.1688.com/offer/']")
      .first()
      .waitFor({ state: "attached", timeout: 15_000 })
      .catch(() => undefined);
    await resultPage.waitForTimeout(1500);
    if (await is1688AuthOrCaptchaPage(resultPage)) {
      throw new SourceLoginRequiredError("1688", resultPage.url());
    }

    const rawCards = await resultPage.evaluate(`(() => {
      const pickCardImage = (container) => {
        if (!container) return "";
        const imgs = Array.from(container.querySelectorAll("img"));
        const normalizeSrc = (img) => {
          const candidates = [
            img.getAttribute("src"),
            img.getAttribute("data-src"),
            img.getAttribute("data-lazy-src"),
            img.currentSrc,
          ];
          for (const raw of candidates) {
            const val = (raw || "").trim();
            if (!val || val.startsWith("data:")) continue;
            return val.startsWith("//") ? "https:" + val : val;
          }
          return "";
        };
        const scored = imgs
          .map((img) => {
            const src = normalizeSrc(img);
            if (!src) return null;
            const rect = img.getBoundingClientRect();
            const w = Math.max(rect.width || 0, img.naturalWidth || 0);
            const h = Math.max(rect.height || 0, img.naturalHeight || 0);
            const isSmallBadge = (w > 0 && w < 45) || (h > 0 && h < 45) || /icon|logo|badge|avatar|emoji/i.test(src);
            const isAlibabaCdn = /alicdn\\.com\\/img\\/|cbu\\d+\\.alicdn\\.com/i.test(src);
            const score = (isSmallBadge ? -100 : 0) + (isAlibabaCdn ? 50 : 0) + Math.min(w, 300);
            return { src, score };
          })
          .filter(Boolean)
          .sort((a, b) => b.score - a.score);
        return scored[0]?.src || "";
      };

      const parseCardText = (text) => {
        const moqMatch = text.match(/(\\d+)\\s*(?:双|件|个)?起批/);
        const priceMatch = text.match(/¥\\s*(\\d+(?:\\s*\\.\\s*\\d+)?)/);
        const feeMatch = text.match(/(?:运费|快递|物流)[^\\d¥￥\\n]{0,16}[¥￥]?\\s*(\\d+(?:\\.\\d{1,2})?)\\s*(?:元|起)?/);
        const feeVal = feeMatch ? Number(feeMatch[1]) : NaN;
        const strippedFree = text.replace(/满\\s*\\d+(?:\\.\\d+)?\\s*(?:元|件|双|kg|公斤)?\\s*包邮/gi, "");
        return {
          moq: moqMatch ? Number(moqMatch[1]) : null,
          priceCny: priceMatch ? Number(priceMatch[1].replace(/\\s+/g, "")) : null,
          cardText: text,
          freeShipping: /(?:包邮|免运费|免邮)/.test(strippedFree),
          shippingCostCny: Number.isFinite(feeVal) && feeVal >= 0 && feeVal <= 100 ? feeVal : null,
        };
      };

      const offerCards = Array.from(document.querySelectorAll(".searchOffer, [class*='searchOfferItem']"));
      if (offerCards.length > 0) {
        return offerCards.map((card) => {
          const text = (card.innerText || card.textContent || "").replace(/\\s+/g, " ").trim();
          const detailAnchor = card.querySelector("a[href*='detail.1688.com/offer/']");
          const offerIdAnchor = card.querySelector("a[href*='offerId=']");
          const rawHref = detailAnchor?.href || offerIdAnchor?.href || "";
          const dataEl = card.hasAttribute("data-offer-id") || card.hasAttribute("data-offerid") || card.hasAttribute("offer-id")
            ? card
            : card.querySelector("[data-offer-id], [data-offerid], [offer-id]");
          const attrId = dataEl?.getAttribute("data-offer-id") || dataEl?.getAttribute("data-offerid") || dataEl?.getAttribute("offer-id") || "";
          const hrefId = rawHref.match(/detail\\.1688\\.com\\/offer\\/(\\d+)\\.html/i)?.[1]
            || rawHref.match(/[?&]offerId=(\\d+)/i)?.[1]
            || "";
          const offerId = /^\\d+$/.test(hrefId) ? hrefId : (/^\\d+$/.test(attrId) ? attrId : "");
          const titleRaw = (card.querySelector("[class*='title'], [class*='subject']")?.textContent || text)
            .replace(/\\s+/g, " ")
            .replace(/^找相似\\s*/, "")
            .trim();
          const title = titleRaw.split("¥")[0]?.trim() || titleRaw;
          return {
            url: detailAnchor?.href || (offerId ? "https://detail.1688.com/offer/" + offerId + ".html" : rawHref),
            offerId,
            title,
            mainImageUrl: pickCardImage(card),
            ...parseCardText(text),
          };
        });
      }

      const anchors = Array.from(document.querySelectorAll("a[href*='detail.1688.com/offer/']"));
      return anchors.map((anchor) => {
        const card = anchor.closest("[class*='offer'], [class*='card'], li, div") ?? anchor.parentElement;
        const text = ((card?.innerText ?? card?.textContent) ?? anchor.textContent ?? "").replace(/\\s+/g, " ").trim();
        return {
          url: anchor.href,
          title: anchor.getAttribute("title") || anchor.textContent?.trim() || "",
          mainImageUrl: pickCardImage(card),
          ...parseCardText(text),
        };
      });
    })()`);

    const hints = parse1688SearchCandidateLinks(rawCards, limit);
    const candidates = hints
      .map((hint) => build1688CandidateFromSearchCard(hint, input.sizeConfig))
      .filter((item): item is AlibabaSupplierCandidate => item !== null);
    if (input.enrichDetails === false) {
      if (options?.database && candidates.length > 0) {
        await write1688ImageSearchCache(
          options.database,
          input.imageUrl,
          candidates,
          limit,
          options.now ?? new Date(),
        );
      }
      return candidates;
    }
    const enrichIndices = pickDetailEnrichmentIndices(candidates, input.maxDetailEnrich ?? 2);
    if (enrichIndices.length > 0) {
      const toEnrich = enrichIndices.map((idx) => candidates[idx]!);
      const { items: enrichedItems } = await enrich1688SuppliersDetails(context, toEnrich, {
        ...(options?.database ? { database: options.database } : {}),
        ...(options?.now ? { now: options.now } : {}),
        ...(input.sizeConfig ? { sizeConfig: input.sizeConfig } : {}),
        ...(input.bypassCache ? { bypassCache: input.bypassCache } : {}),
      });
      enrichIndices.forEach((idx, pos) => {
        if (enrichedItems[pos]) {
          candidates[idx] = enrichedItems[pos]!;
        }
      });
    }
    return candidates;
  } finally {
    if (resultPage !== page) {
      await resultPage.close().catch(() => undefined);
    }
    await page.close().catch(() => undefined);
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function pickDetailEnrichmentIndices(
  candidates: readonly AlibabaSupplierCandidate[],
  maxCount = 3,
): number[] {
  if (candidates.length === 0 || maxCount <= 0) return [];
  const bounded = Math.min(candidates.length, maxCount);
  const scored = candidates.map((c, idx) => {
    const moqOk = c.moq === null || c.moq <= 2;
    const baseCost = c.supplierPriceCny + (c.shippingCostCny ?? 5);
    return { idx, moqOk, baseCost };
  });
  scored.sort((a, b) => {
    if (a.moqOk !== b.moqOk) return a.moqOk ? -1 : 1;
    if (a.idx === 0 || b.idx === 0) return a.idx === 0 ? -1 : 1;
    return a.baseCost - b.baseCost;
  });
  return scored.slice(0, bounded).map((item) => item.idx);
}

export interface Cached1688SupplierDetail {
  productId: string;
  shippingCostCny: number | null;
  weightKg: number | null;
  packageDimensionsCm?: NonNullable<PackageParameters["dimensionsCm"]>;
  moq: number | null;
  availableSizes: string[];
}

interface Cached1688ImageSearchPayload {
  limit: number;
  items: AlibabaSupplierCandidate[];
}

export async function read1688ImageSearchCache(
  database: AsyncServiceDatabase,
  imageUrl: string,
  now: Date,
  sizeConfig?: CoreSizeConfig,
  limit = 5,
): Promise<AlibabaSupplierCandidate[] | null> {
  const key = imageUrl.trim();
  if (!key) return null;
  try {
    const row = await database.queryOne<{ candidatesJson: string; expiresAt: string }>(
      `
        SELECT candidates_json AS "candidatesJson", expires_at AS "expiresAt"
        FROM collection_1688_image_search_cache
        WHERE image_url = $1
      `,
      [key],
    );
    if (!row || row.expiresAt <= now.toISOString()) return null;
    const parsed = JSON.parse(row.candidatesJson) as Cached1688ImageSearchPayload;
    if (!parsed || !Array.isArray(parsed.items) || parsed.items.length === 0) return null;
    if (parsed.items.some((item) => item.detailAuthBlocked)) return null;
    if (parsed.items.length < limit && parsed.limit < limit) return null;
    const targetSizes = sizeConfig?.coreSizes ?? WOMEN_SHOES_CORE_SIZES;
    return parsed.items.slice(0, limit).map((item) => ({
      ...item,
      coreSizeCoverage: extractCoreSizeCoverage(item.availableSizes ?? [], targetSizes),
    }));
  } catch {
    return null;
  }
}

export async function write1688ImageSearchCache(
  database: AsyncServiceDatabase,
  imageUrl: string,
  items: readonly AlibabaSupplierCandidate[],
  limit: number,
  now: Date,
  ttlMs = ALIBABA_IMAGE_SEARCH_CACHE_TTL_MS,
): Promise<void> {
  const key = imageUrl.trim();
  if (!key || items.length === 0 || items.some((item) => item.detailAuthBlocked)) return;
  try {
    const payload: Cached1688ImageSearchPayload = {
      limit,
      items: [...items],
    };
    const fetchedAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
    await database.execute(
      `
        INSERT INTO collection_1688_image_search_cache (image_url, candidates_json, fetched_at, expires_at)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT(image_url) DO UPDATE SET
          candidates_json = excluded.candidates_json,
          fetched_at = excluded.fetched_at,
          expires_at = excluded.expires_at
      `,
      [key, JSON.stringify(payload), fetchedAt, expiresAt],
    );
  } catch {
    // Ignore cache write errors
  }
}

export async function read1688DetailCacheBatch(
  database: AsyncServiceDatabase,
  productIds: readonly string[],
  now: Date,
): Promise<Map<string, Cached1688SupplierDetail>> {
  const result = new Map<string, Cached1688SupplierDetail>();
  if (productIds.length === 0) return result;
  try {
    const rows = await database.query<{ productId: string; detailJson: string; expiresAt: string }>(
      `
        SELECT product_id AS "productId", detail_json AS "detailJson", expires_at AS "expiresAt"
        FROM collection_1688_detail_cache
        WHERE product_id = ANY($1::text[])
      `,
      [Array.from(new Set(productIds))],
    );
    const nowIso = now.toISOString();
    for (const row of rows) {
      if (row.expiresAt <= nowIso) continue;
      try {
        const parsed = JSON.parse(row.detailJson) as Cached1688SupplierDetail;
        if (parsed && typeof parsed === "object" && parsed.productId) {
          result.set(row.productId, parsed);
        }
      } catch {
        // Ignore malformed cache entries
      }
    }
  } catch {
    // Ignore cache read failures so live enrichment continues
  }
  return result;
}

export async function write1688DetailCache(
  database: AsyncServiceDatabase,
  candidate: AlibabaSupplierCandidate,
  now: Date,
  ttlMs = ALIBABA_DETAIL_CACHE_TTL_MS,
): Promise<void> {
  if (candidate.detailAuthBlocked || (candidate.warnings && candidate.warnings.length > 0)) {
    return;
  }
  try {
    const payload: Cached1688SupplierDetail = {
      productId: candidate.productId,
      shippingCostCny: candidate.shippingCostCny,
      weightKg: candidate.weightKg,
      ...(candidate.packageDimensionsCm ? { packageDimensionsCm: candidate.packageDimensionsCm } : {}),
      moq: candidate.moq,
      availableSizes: candidate.availableSizes,
    };
    const fetchedAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
    await database.execute(
      `
        INSERT INTO collection_1688_detail_cache (product_id, detail_json, fetched_at, expires_at)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT(product_id) DO UPDATE SET
          detail_json = excluded.detail_json,
          fetched_at = excluded.fetched_at,
          expires_at = excluded.expires_at
      `,
      [candidate.productId, JSON.stringify(payload), fetchedAt, expiresAt],
    );
  } catch {
    // Ignore cache write errors
  }
}

export function applyCached1688Detail(
  candidate: AlibabaSupplierCandidate,
  cached: Cached1688SupplierDetail,
  sizeConfig?: CoreSizeConfig,
): AlibabaSupplierCandidate {
  const availableSizes = cached.availableSizes.length > 0 ? cached.availableSizes : candidate.availableSizes;
  const targetSizes = sizeConfig?.coreSizes ?? WOMEN_SHOES_CORE_SIZES;
  return {
    ...candidate,
    ...(cached.packageDimensionsCm ? { packageDimensionsCm: cached.packageDimensionsCm } : {}),
    shippingCostCny: cached.shippingCostCny !== null ? cached.shippingCostCny : candidate.shippingCostCny,
    weightKg: candidate.weightKg ?? cached.weightKg,
    moq: candidate.moq ?? cached.moq,
    availableSizes,
    coreSizeCoverage: availableSizes.length > 0
      ? extractCoreSizeCoverage(availableSizes, targetSizes)
      : extractCoreSizeCoverage([], targetSizes),
  };
}

export async function enrich1688SuppliersDetails(
  context: BrowserContext | null,
  candidates: readonly AlibabaSupplierCandidate[],
  options?: {
    database?: AsyncServiceDatabase;
    now?: Date;
    sizeConfig?: CoreSizeConfig;
    bypassCache?: boolean;
  },
): Promise<{ items: AlibabaSupplierCandidate[]; warnings: string[] }> {
  const now = options?.now ?? new Date();
  const cachedMap = options?.database && !options?.bypassCache
    ? await read1688DetailCacheBatch(options.database, candidates.map((c) => c.productId), now)
    : new Map<string, Cached1688SupplierDetail>();

  const items: AlibabaSupplierCandidate[] = [];
  const warnings: string[] = [];

  for (const candidate of candidates) {
    const cached = cachedMap.get(candidate.productId);
    if (cached) {
      items.push(applyCached1688Detail(candidate, cached, options?.sizeConfig));
      continue;
    }
    if (!context) {
      items.push(candidate);
      continue;
    }
    const enriched = await enrich1688CandidateFromDetailPage(context, candidate, options?.sizeConfig);
    if (enriched.warnings && enriched.warnings.length > 0) {
      warnings.push(...enriched.warnings);
    }
    if (options?.database && !enriched.detailAuthBlocked && !(enriched.warnings && enriched.warnings.length > 0)) {
      await write1688DetailCache(options.database, enriched, now);
    }
    items.push(enriched);
  }

  return {
    items,
    warnings: Array.from(new Set(warnings)),
  };
}

export async function enrich1688CandidateFromDetailPage(
  context: BrowserContext,
  candidate: AlibabaSupplierCandidate,
  sizeConfig?: CoreSizeConfig,
): Promise<AlibabaSupplierCandidate> {
  const detailPage = await context.newPage();
  const capturedPayloads: string[] = [];
  detailPage.on("response", async (res) => {
    try {
      const url = res.url();
      const ct = res.headers()["content-type"] || "";
      if (ct.includes("json") && /freight|logistics|shipping|offer|detail|mtop/i.test(url)) {
        const text = await res.text().catch(() => "");
        if (text && /freight|totalCost|shipping|skuProps|weight/i.test(text)) {
          capturedPayloads.push(text.slice(0, 20_000));
        }
      }
    } catch {
      // ignore background response read failures
    }
  });
  try {
    await detailPage.goto(candidate.canonicalUrl, {
      waitUntil: "domcontentloaded",
      timeout: 15_000,
    });
    await detailPage.waitForTimeout(1500);
    if (await is1688AuthOrCaptchaPage(detailPage)) {
      const recoveryUrl = detailPage.url() || candidate.canonicalUrl;
      return {
        ...candidate,
        detailAuthBlocked: true,
        authRecoveryUrl: recoveryUrl,
        warnings: Array.from(new Set([
          ...(candidate.warnings ?? []),
          `1688 详情页触发登录或滑块验证码风控（${recoveryUrl}），未能采集真实重量/运费/尺码`,
        ])),
      };
    }

    const detailSnapshot = await detailPage.evaluate(`(() => {
      const collectTexts = (selector) => Array.from(document.querySelectorAll(selector))
        .map((el) => (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim())
        .filter(Boolean);
      const logisticsText = collectTexts(
        "[class*='logistics'], [class*='freight'], [class*='shipping'], [class*='delivery'], [class*='express']",
      ).join(" | ");
      const skuDomText = collectTexts("[class*='sku'], [class*='prop'], [class*='size']")
        .filter((t) => t.length < 600)
        .join(" | ");
      const bodyText = (document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 5000);
      const initData = window.__INIT_DATA ?? window.__GLOBAL_DATA ?? window.__STORE_DATA__ ?? null;

      let availableSizes = [];
      let freightJsonText = "";
      let weightText = "";
      const walk = (node, depth = 0) => {
        if (!node || typeof node !== "object" || depth > 7) return;
        if (Array.isArray(node)) {
          for (const item of node.slice(0, 30)) walk(item, depth + 1);
          return;
        }
        if (Array.isArray(node.skuProps)) {
          for (const prop of node.skuProps) {
            const propName = String(prop?.prop || "");
            if (/尺码|鞋码|码数|size/i.test(propName) && Array.isArray(prop?.value)) {
              for (const val of prop.value) {
                const name = String(val?.name || "").trim();
                if (name && !availableSizes.includes(name)) availableSizes.push(name);
              }
            }
          }
        }
        for (const [key, val] of Object.entries(node)) {
          if (/freight|shippingFee|expressFee|postFee/i.test(key) && val != null) {
            freightJsonText += " " + JSON.stringify({ [key]: val });
          }
          if (/weight|suttle/i.test(key) && (typeof val === "number" || typeof val === "string")) {
            weightText += " " + key + ":" + String(val);
          }
          if (val && typeof val === "object") walk(val, depth + 1);
        }
      };
      if (initData) walk(initData);

      return {
        logisticsText,
        skuDomText,
        bodyText,
        availableSizes,
        freightJsonText,
        weightText,
      };
    })()`) as {
      logisticsText?: string;
      skuDomText?: string;
      bodyText?: string;
      availableSizes?: string[];
      freightJsonText?: string;
      weightText?: string;
    };

    const packageDimensionsCm = candidate.packageDimensionsCm ?? extract1688PackageDimensions(
      `${detailSnapshot.logisticsText ?? ""} ${detailSnapshot.bodyText ?? ""}`,
    );
    const parsedShipping =
      extractDomesticShippingCny(detailSnapshot.logisticsText ?? "") ??
      extractDomesticShippingCny(detailSnapshot.freightJsonText ?? "") ??
      extractDomesticShippingCny(detailSnapshot.bodyText ?? "") ??
      extractDomesticShippingCny(capturedPayloads.join("\n"));

    const resolvedShipping = parsedShipping !== null ? parsedShipping : candidate.shippingCostCny;
    const resolvedWeight =
      candidate.weightKg ??
      extractWeightKgFromText(`${detailSnapshot.weightText ?? ""} ${detailSnapshot.bodyText ?? ""}`);

    const domSizes = extractSizesFromSkuText(detailSnapshot.skuDomText || detailSnapshot.bodyText || "", sizeConfig);
    const initSizes = Array.isArray(detailSnapshot.availableSizes)
      ? detailSnapshot.availableSizes.filter((s) => typeof s === "string" && s.trim().length > 0)
      : [];
    const availableSizes = initSizes.length > 0
      ? initSizes
      : domSizes.length > 0
        ? domSizes
        : candidate.availableSizes;
    const targetCoreSizes = sizeConfig?.coreSizes ?? WOMEN_SHOES_CORE_SIZES;
    const coreSizeCoverage = availableSizes.length > 0
      ? extractCoreSizeCoverage(availableSizes, targetCoreSizes)
      : extractCoreSizeCoverage([], targetCoreSizes);

    return {
      ...candidate,
      shippingCostCny: resolvedShipping,
      moq: candidate.moq ?? extractMoqFromHtml(detailSnapshot.bodyText ?? ""),
      weightKg: resolvedWeight,
      ...(packageDimensionsCm ? { packageDimensionsCm } : {}),
      availableSizes,
      coreSizeCoverage,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "detail page error";
    return {
      ...candidate,
      warnings: Array.from(new Set([...(candidate.warnings ?? []), `1688 详情页抓取异常: ${message}`])),
    };
  } finally {
    await detailPage.close().catch(() => undefined);
  }
}

export function extractSizesFromSkuText(text: string, sizeConfig?: CoreSizeConfig): string[] {
  if (!text) return [];
  if (sizeConfig?.coreSizes && sizeConfig.coreSizes.length === 0 && !sizeConfig.sizePattern) {
    return [];
  }
  const sectionMatch = text.match(/(?:尺码|鞋码|码数|规格|Size)\s*[:：]?\s*([\s\S]{0,400})/i);
  const target = sectionMatch?.[1] ?? "";
  if (!target) return [];
  const sizes: string[] = [];
  if (sizeConfig?.sizePattern) {
    const customRegex = new RegExp(sizeConfig.sizePattern, "gi");
    for (const m of target.matchAll(customRegex)) {
      const val = (m[1] ?? m[0])?.trim();
      if (val && !sizes.includes(val)) sizes.push(val);
    }
    return sizes;
  }
  if (sizeConfig?.coreSizes && sizeConfig.coreSizes.some((s) => !/^\d+$/.test(s))) {
    const letterMatches = target.matchAll(/(?:^|[\s|/])(XXS|XS|S|M|L|XL|XXL|2XL|3XL|4XL)(?=\s*(?:码|¥|￥|库存|$|[\s|/]))/gi);
    for (const m of letterMatches) {
      const val = m[1]?.trim().toUpperCase();
      if (val && !sizes.includes(val)) sizes.push(val);
    }
    return sizes;
  }
  // 匹配独立鞋码（如 35..44，或 CN36/EU38），排除价格 ¥29 和库存数字 9933
  const matches = target.matchAll(/(?:^|[\s|/])((?:CN|EU)?(?:3[4-9]|4[0-5]))(?=\s*(?:码|¥|￥|库存|$|[\s|/]))/gi);
  for (const m of matches) {
    const val = m[1]?.trim();
    if (val && !sizes.includes(val)) sizes.push(val);
  }
  return sizes;
}

export function extractShoeSizesFromSkuText(text: string): string[] {
  return extractSizesFromSkuText(text);
}

export function extract1688PackageDimensions(text: string): PackageParameters["dimensionsCm"] {
  const explicit = text.match(/(?:含包装尺寸|包装尺寸|包裹尺寸)\s*[:：]?\s*((?:\d+(?:\.\d+)?\s*(?:cm|厘米)?\s*[×x*]\s*){2}\d+(?:\.\d+)?\s*(?:cm|厘米))/i);
  return explicit?.[1]
    ? extractPackageParameters([{ name: "包装尺寸", value: explicit[1] }])?.dimensionsCm
    : undefined;
}

export function extractWeightKgFromText(text: string): number | null {
  if (!text) return null;
  const kgMatch = text.match(/(?:重量|毛重|净重|单重|weight)\s*[:：]?\s*(\d+(?:\.\d{1,3})?)\s*(?:kg|千克|公斤)/i);
  if (kgMatch?.[1]) {
    const val = Number(kgMatch[1]);
    if (Number.isFinite(val) && val >= 0.05 && val <= 5) return Number(val.toFixed(3));
  }
  const gMatch = text.match(/(?:重量|毛重|净重|单重|weight)\s*[:：]?\s*(\d+(?:\.\d{1,2})?)\s*(?:g|克)\b/i);
  if (gMatch?.[1]) {
    const val = Number(gMatch[1]) / 1000;
    if (Number.isFinite(val) && val >= 0.05 && val <= 5) return Number(val.toFixed(3));
  }
  return null;
}

async function is1688AuthOrCaptchaPage(page: Page): Promise<boolean> {
  const currentUrl = page.url().toLowerCase();
  if (
    currentUrl.includes("login.1688.com") ||
    currentUrl.includes("login.taobao.com") ||
    currentUrl.includes("login.alibaba.com") ||
    currentUrl.includes("passport.1688.com") ||
    currentUrl.includes("baxia") ||
    currentUrl.includes("sec.1688.com") ||
    currentUrl.includes("_____tmd_____") ||
    currentUrl.includes("/punish") ||
    currentUrl.includes("x5sec")
  ) {
    return true;
  }
  const text = await page.locator("body").innerText().catch(() => "");
  return /请拖动滑块|滑动验证|安全验证|人机验证|访问受限|异常流量|验证码|亲，请登录|扫码登录/.test(text.slice(0, 2000));
}

export function extractDomesticShippingCny(html: string): number | null {
  if (!html) return null;
  const feeMatch = html.match(/(?:运费|快递|物流)[^\d¥￥\n]{0,16}[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*(?:元|起)?/);
  if (feeMatch?.[1]) {
    const val = Number(feeMatch[1]);
    if (Number.isFinite(val) && val >= 0 && val <= 100) return val;
  }
  const jsonFeeMatch = html.match(/"(?:totalCost|freight|shippingFee|expressFee|postFee)"\s*:\s*"?(\d+(?:\.\d{1,2})?)"?/);
  if (jsonFeeMatch?.[1]) {
    const val = Number(jsonFeeMatch[1]);
    if (Number.isFinite(val) && val >= 0 && val <= 100) return val;
  }
  const stripped = html.replace(/满\s*\d+(?:\.\d+)?\s*(?:元|件|双|kg|公斤)?\s*包邮/gi, "");
  if (/(?:包邮|免运费|免邮)/.test(stripped)) return 0;
  return null;
}

function extractMoqFromHtml(html: string): number | null {
  const match = html.match(/(\d+)\s*(?:双|件|个)?起批/);
  if (!match?.[1]) return null;
  const val = Number(match[1]);
  return Number.isInteger(val) && val >= 1 ? val : null;
}
