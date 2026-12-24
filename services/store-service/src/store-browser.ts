import {
  launchManagedCloakBrowserContext,
  resolvePinnedChromiumVersion,
} from "@commerce/service-runtime";
import { launchPersistentContext } from "cloakbrowser";
import { basename } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { fingerprintSeed, StoreRequestError, type StorePlatform } from "./stores.js";
import { isSupportedPublicationCategory, normalizeCategoryCatalog, normalizeSheinRuleSet } from "./shein-rules.js";
import {
  SHEIN_CATEGORY_CATALOG_PARSER_VERSION,
  sheinCategoryCatalogScript,
} from "./shein-category-catalog.js";
import { parseSheinCommercePage, sheinCommerceTableScript } from "./shein-commerce.js";
import type { BrowserExecutionIdentity, PublicationStep } from "@commerce/publishing-contracts";

export type BrowserProvider = "cloak" | "ziniao";

export interface StoreBrowserBinding {
  provider: BrowserProvider;
  externalStoreId: string;
  externalStoreName: string;
  verifiedAt?: string;
}

export interface BrowserChallenge {
  challengeId: string;
  kind: "local_file_upload";
  message: string;
  screenshotFilePath?: string;
  expiresAt: string;
}

/** 首次进入编辑器时固定下来的浏览器执行绑定。 */
export interface BrowserIdentityBinding {
  externalStoreId: string;
  platformStoreId: string;
  targetId: string;
  revisionId: string;
  productCode: string;
}

export type BrowserActionResult = (
  | { state: "verified"; verified: true; binding?: BrowserIdentityBinding }
  | { state: "mismatch"; verified: false; mismatches: string[] }
  | {
    state: "identity_mismatch";
    verified: false;
    reason: string;
    expectedIdentity?: Partial<BrowserExecutionIdentity>;
    observedIdentity?: Partial<BrowserExecutionIdentity>;
  }
  | { state: "connection_required"; verified: false; reason: string }
  | { state: "authorization_required"; verified: false; challenge: BrowserChallenge }
  | { state: "upload_busy"; verified: false; reason: string }
  | { state: "resource_timeout"; verified: false; reason: string }
  | { state: "progressed"; verified: false; reason: string }
  | { state: "result_unknown"; verified: false; reason: string }
  | {
    state: "platform_processing" | "published" | "rejected" | "not_found";
    verified: true;
    platformProductId?: string;
    reason?: string;
  }
) & {
  identity?: BrowserExecutionIdentity;
  mediaUpload?: import("@commerce/publishing-contracts").MediaUploadProgress;
  firstListingPads?: import("@commerce/publishing-contracts").FirstListingPad[];
  firstListingGalleries?: import("@commerce/publishing-contracts").FirstListingTarget["galleries"];
};

export interface StorePlatformRuleSet {
  parserVersion: string;
  categories: Array<{
    id: string;
    label: string;
    path?: Array<{ id?: string; label: string }>;
  }>;
  title?: {
    mode: "legacy" | "structured";
    language: string;
    maxLength?: number;
  };
  fields: Array<{
    id: string;
    label?: string;
    labelEn?: string;
    control?: "text" | "textarea" | "select" | "multi-select" | "ratio-list" |
      "radio" | "checkbox" | "number";
    required: boolean;
    requirement?: "required" | "recommended" | "optional";
    options?: string[];
    optionLabels?: Record<string, string>;
    conditions?: Array<{ fieldId: string; equals: string }>;
    constraints?: {
      minLength?: number; maxLength?: number;
      minimum?: number; maximum?: number; step?: number; pattern?: string;
      ratioTotal?: number; maximumSelections?: number;
    };
  }>;
  variantAxes?: Array<{
    id: string;
    label: string;
    labelEn?: string;
    role?: "main" | "other";
    requirement?: "required" | "recommended" | "optional";
    supportsImages?: boolean;
    options: Array<{
      id: string;
      label: string;
      labelEn?: string;
      groupId?: string;
      groupLabel?: string;
    }>;
  }>;
  variantAxisLimit?: number;
  media?: { minimumWidth?: number; minimumHeight?: number; maximumCount?: number };
}

export interface StoreCategoryCatalog {
  parserVersion: string;
  /** 类目树被展开次数或节点上限截断时为 true，调用方据此降低自动采用置信度。 */
  truncated?: boolean;
  /** 本次读取到的节点数量，用于判断一次读取是否覆盖了完整类目树。 */
  nodeCount?: number;
  /** 类目树的读取来源：页面内存数据、DOM 展开或两者合并。 */
  source?: string;
  categories: Array<{
    id: string;
    label: string;
    leaf?: boolean;
    path?: Array<{ id?: string; label: string }>;
  }>;
}

export interface PlatformPublicationObservation {
  state: "platform_processing" | "published" | "rejected" | "result_unknown" | "not_found";
  platformProductId?: string;
  reason?: string;
  identity?: BrowserExecutionIdentity;
}

export interface OnlineProductSummary {
  spu: string;
  itemCode: string;
  title?: string;
}

export interface OnlineProductList {
  expectedCount: number;
  scannedAt: string;
  items: OnlineProductSummary[];
}

export interface PackageValue {
  weightGrams: number;
  dimensionsCm: { length: number; width: number; height: number };
  unit: "cm";
}

export interface OnlineProductSnapshot {
  spu: string;
  itemCode: string;
  productStatus: "online" | "reviewing" | "offline";
  sizes: string[];
  colors: Array<{
    color: string;
    skc: string;
    status: "online" | "offline";
    sizePackages?: Array<{
      size: string;
      package?: Omit<Partial<PackageValue>, "dimensionsCm"> & {
        dimensionsCm?: Partial<PackageValue["dimensionsCm"]>;
      };
    }>;
    cn32?: {
      price?: string;
      package?: Omit<Partial<PackageValue>, "dimensionsCm"> & {
        dimensionsCm?: Partial<PackageValue["dimensionsCm"]>;
      };
      warehouses?: Array<{ name: string; inventory: number }>;
    };
  }>;
}

export interface StoreOrderLine {
  lineId: string;
  orderNumber: string;
  orderStatus: string;
  orderCreatedAt: string;
  updatedAt: string;
  requiredAt: string;
  productName: string;
  productCode: string;
  spec: string;
  sheinSku: string;
  skc: string;
  productId: string;
  trackingNumber: string;
  packageCode: string;
  currency: string;
  expectedIncome: number;
  consumptionTaxCny: number;
  fulfillmentServiceFeeCny: number;
  stockMark: string;
  state: string;
  city: string;
}

export interface StoreReturnItem {
  itemId: string;
  orderLineId: string;
  productId: string;
  productCode: string;
  productName: string;
  sku: string;
  spec: string;
  quantity: number;
}

export interface StoreReturnCase {
  returnId: string;
  returnNumber: string;
  orderNumber: string;
  status: string;
  returnPackageStatus?: string;
  reason: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string;
  currency: string;
  refundAmount: number;
  carrier: string;
  trackingNumber: string;
  items: StoreReturnItem[];
}

export interface StoreCommerceQuery {
  from: string;
  to: string;
  cursor?: string;
}

export interface StoreCommercePage<T> {
  items: T[];
  nextCursor?: string;
}

export interface Cn46BackfillPlan {
  spu: string;
  itemCode: string;
  sourceSize: "CN32";
  targetSize: "CN46";
  colors: Array<{
    color: string;
    skc: string;
    price: string;
    package: PackageValue;
    warehouse: { name: string; inventory: 1 };
  }>;
}

export interface Cn46Verification {
  productStatus: "online" | "reviewing" | "offline";
  colors: Array<{
    color: string;
    skc?: string;
    price?: string;
    package?: Array<string | number | undefined>;
    warehouse?: { name: string; inventory?: string | number };
  }>;
}

export type MaintenanceSubmissionResult = (
  | { state: "succeeded" | "reviewing"; reason?: string }
  | { state: "failed" | "result_unknown"; reason: string }
) & { verification?: Cn46Verification };

export const sheinSellerLoginUrl = "https://sso.geiwohuo.com/#/login";
const sheinSellerHomeUrl = "https://www.geiwohuo.com/#/oversea-home";
const sheinOrdersUrl = "https://sso.geiwohuo.com/#/gsp/order-management/list";
const sheinReturnsUrl = "https://sso.geiwohuo.com/#/gsp/order-management/after-sales-list";

export interface StoreBrowserSessions {
  openPersistentContext(options: {
    profileDirectory: string;
    fingerprintSeed: number;
    visible: boolean;
    /** 该店铺固定的住宅代理出口。 */
    proxyUrl: string;
  }): Promise<BrowserContext>;
}

export interface SheinMarketKeywordEntry {
  rank: number;
  keyword: string;
  translation: string;
  category: string;
  searchPopularity: string;
  searchGrowthRate: string;
  rankingType: "popular" | "fast_growing";
}

export interface SheinMarketKeywordsOptions {
  category?: "women_shoes" | "women_apparel" | "women_bags";
  site?: "US";
  limit?: number;
}

export interface SheinMarketKeywordsResult {
  site: "US";
  categoryLabel: string;
  statisticsPeriod: string;
  collectedAt: string;
  popular: SheinMarketKeywordEntry[];
  fastGrowing: SheinMarketKeywordEntry[];
}

export interface SheinTrendingProductEntry {
  rank: number;
  productId: string;
  productUrl: string;
  title: string;
  mainImageUrl: string;
  priceUsd: number | null;
  reviewCount: number;
  keywords: string[];
  category: string;
  salesTrend: string;
}

export interface SheinTrendingProductsResult {
  site: "US";
  categoryLabel: string;
  statisticsPeriod: string;
  collectedAt: string;
  items: SheinTrendingProductEntry[];
}

export interface ManagedStoreBrowser {
  connect(input: StoreBrowserInput): Promise<"connected" | "needs_login" | "store_mismatch">;
  /**
   * 短时身份检查：只读当前店铺窗口的登录态与平台店铺身份，不等待人工登录。
   * 连接恢复流程按周期调用它，所以实现不能长时间阻塞，也不能把用户正在操作的页面导航走。
   */
  checkConnection?(input: StoreBrowserInput & { openIfMissing?: boolean }): Promise<StoreConnectionCheck>;
  openPublishingPage(input: StoreBrowserInput & { title: string }): Promise<{ verified: boolean; mismatches?: string[] }>;
  listExternalStores?(): Promise<Array<{ externalStoreId: string; name: string }>>;
  readRules?(input: StoreBrowserInput & {
    categoryId: string;
    /** catalog 只用于采集类目字段方案，不限制在已支持的发布类目范围内。 */
    scope?: "publication" | "catalog";
    /** 采集时由调用方提供的类目名称，来自本地类目树。 */
    categoryLabel?: string;
  }): Promise<StorePlatformRuleSet>;
  readCategories?(input: StoreBrowserInput): Promise<StoreCategoryCatalog>;
  listOnlineProducts?(input: StoreBrowserInput): Promise<OnlineProductList>;
  readOnlineProduct?(input: StoreBrowserInput & {
    spu: string;
    itemCode: string;
  }): Promise<OnlineProductSnapshot>;
  readOrders?(input: StoreBrowserInput & StoreCommerceQuery): Promise<StoreCommercePage<StoreOrderLine>>;
  readReturns?(input: StoreBrowserInput & StoreCommerceQuery): Promise<StoreCommercePage<StoreReturnCase>>;
  fetchSheinMarketKeywords?(input: StoreBrowserInput & SheinMarketKeywordsOptions): Promise<SheinMarketKeywordsResult>;
  fetchSheinTrendingProducts?(input: StoreBrowserInput & SheinMarketKeywordsOptions): Promise<SheinTrendingProductsResult>;
  submitCn46Backfill?(input: StoreBrowserInput & {
    plan: Cn46BackfillPlan;
  }): Promise<MaintenanceSubmissionResult>;
  fillAndVerify?(input: StoreBrowserInput & {
    attemptId: string;
    categoryId: string;
    content: unknown;
    submissionMode: "manual" | "automatic";
    /** 认领时固定的草稿修订与货号，用于建立并核对浏览器执行绑定。 */
    revisionId?: string;
    productCode?: string;
  }): Promise<BrowserActionResult>;
  runPublicationStep?(input: StoreBrowserInput & {
    attemptId: string;
    step: PublicationStep;
    categoryId: string;
    content: unknown;
    submissionMode: "manual" | "automatic";
    revisionId: string;
    productCode: string;
    platformProductId?: string;
    storeSkus?: string[];
    title?: string;
    submittedAt?: string;
  }): Promise<BrowserActionResult>;
  submit?(input: StoreBrowserInput & {
    attemptId: string;
    revisionId?: string;
    productCode?: string;
  }): Promise<PlatformPublicationObservation>;
  syncStatus?(input: StoreBrowserInput & {
    attemptId?: string;
    revisionId?: string;
    productCode?: string;
    platformProductId?: string;
    storeSkus: string[];
    title: string;
    submittedAt?: string;
  }): Promise<PlatformPublicationObservation>;
  observeFirstListing?(input: StoreBrowserInput, target: import("@commerce/publishing-contracts").FirstListingTarget):
    Promise<import("@commerce/publishing-contracts").FirstListingObservation | null>;
  applyFirstListing?(input: StoreBrowserInput, target: import("@commerce/publishing-contracts").FirstListingTarget,
    action: import("@commerce/publishing-contracts").FirstListingAction, quoteCents?: number): Promise<"submitted" | "not_applied" | "unknown">;
  verifyFirstListingWarehouse?(input: StoreBrowserInput): Promise<boolean>;
  confirmAuthorization?(input: StoreBrowserInput & {
    challengeId: string;
  }): Promise<BrowserActionResult>;
  closeAll?(): Promise<void>;
}

/** @deprecated Use ManagedStoreBrowser for new provider implementations. */
export type StoreAdapter = ManagedStoreBrowser;

export type StoreAdapters = Record<StorePlatform, ManagedStoreBrowser>;

export interface StoreBrowserInput {
  storeId: string;
  platformStoreId: string;
  profileDirectory: string;
  visible: boolean;
  /** CloakBrowser 店铺必填；紫鸟使用绑定设备的出口。 */
  proxyUrl?: string;
  externalStoreId?: string;
  externalStoreName?: string;
}

/**
 * 短时连接检查的结果。`unavailable` 表示窗口或代理当前不可达，
 * 它不是登录失效，恢复流程会把它转成需要处理而不是继续空等。
 */
export type StoreConnectionCheck = "connected" | "needs_login" | "store_mismatch" | "unavailable";

interface ActiveSession {
  context: BrowserContext;
  profileDirectory: string;
  proxyUrl: string | undefined;
}

export function createCloakStoreBrowserSessions(): StoreBrowserSessions {
  return {
    openPersistentContext: ({ profileDirectory, fingerprintSeed: seed, visible, proxyUrl }) =>
      launchManagedCloakBrowserContext(
        () =>
          launchPersistentContext({
            userDataDir: profileDirectory,
            headless: !visible,
            args: [`--fingerprint=${seed}`],
            browserVersion: resolvePinnedChromiumVersion(),
            releaseChannel: "stable",
            humanize: true,
            // 每个店铺一个固定的住宅 IP。geoip 让时区、语言和 WebRTC 出口跟着代理落地
            // 区域走，否则指纹里的时区会和 IP 地区互相矛盾。
            proxy: proxyUrl,
            geoip: true,
          }),
        { owner: "store:shein" },
      ),
  };
}

export function createSheinStoreAdapter(browserSessions: StoreBrowserSessions): StoreAdapter {
  const activeSessions = new Map<string, ActiveSession>();
  const verifiedAttempts = new Map<string, { page: Page; content: unknown }>();
  return {
    checkConnection: async (input) => {
      if (input.openIfMissing === false) {
        const page = activeSessions.get(input.storeId)?.context.pages()[0];
        return page ? expectedStoreStatus(page, input.platformStoreId) : "needs_login";
      }
      const context = await activeContext(activeSessions, browserSessions, input);
      const page = context.pages()[0] ?? await context.newPage();
      // 窗口可能正停在用户正在操作的登录页；只有完全没打开过卖家页面时才导航，
      // 否则会把验证码或密码输入打断。
      if (!isSellerHostname(safeHostname(page.url()))) {
        try {
          await page.goto(sheinSellerLoginUrl, { waitUntil: "domcontentloaded" });
        } catch {
          return "unavailable";
        }
      }
      await page.bringToFront();
      return await expectedStoreStatus(page, input.platformStoreId);
    },
    connect: async (input) => {
      const context = await activeContext(activeSessions, browserSessions, input);
      const page = context.pages()[0] ?? await context.newPage();
      await page.goto(sheinSellerLoginUrl, { waitUntil: "domcontentloaded" });
      await page.bringToFront();
      return waitForExpectedStore(page, input.platformStoreId);
    },
    openPublishingPage: async (input) => {
      const context = await activeContext(activeSessions, browserSessions, input);
      const page = context.pages()[0] ?? await context.newPage();
      await page.goto(sheinSellerHomeUrl, { waitUntil: "domcontentloaded" });
      if (await expectedStoreStatus(page, input.platformStoreId) !== "connected") {
        return { verified: false, mismatches: ["The SHEIN store session needs login."] };
      }
      await page.getByText("商品", { exact: true }).first().click();
      await page.getByText("商品发布", { exact: true }).first().click();
      await page.evaluate(showPublishingNotice, { platformStoreId: input.platformStoreId, title: input.title });
      await page.bringToFront();
      return { verified: true };
    },
    readRules: async (input) => {
      const page = await connectedPublishingPage(activeSessions, browserSessions, input);
      await selectCategory(page, input.categoryId);
      const rules = normalizeSheinRuleSet(
        await page.evaluate(extractSheinRules, input.categoryId) as Record<string, unknown>,
        "shein-women-shoes-cloak-1",
      );
      const category = rules.categories.find((item) => item.id === input.categoryId);
      if ((input.scope ?? "publication") === "publication"
        && (!category || !isSupportedPublicationCategory(category.id, category.label))) {
        throw new StoreRequestError(
          "unsupported_publication_scope",
          "CloakBrowser automation currently supports SHEIN US women shoes and women apparel only.",
          409,
        );
      }
      if (!rules.fields.length) {
        throw new StoreRequestError(
          "platform_rules_unrecognized",
          "The current SHEIN women-shoes or women-apparel publishing fields could not be identified reliably.",
          409,
        );
      }
      return rules;
    },
    readCategories: async (input) => {
      const page = await connectedPublishingPage(activeSessions, browserSessions, input);
      const catalog = await page.evaluate(sheinCategoryCatalogScript());
      const normalized = normalizeCategoryCatalog(
        catalog as Record<string, unknown>,
        SHEIN_CATEGORY_CATALOG_PARSER_VERSION,
      );
      if (!normalized.categories.length) {
        throw new StoreRequestError(
          "platform_category_catalog_unrecognized",
          "The current SHEIN publishing page category tree could not be read.",
          409,
        );
      }
      return normalized;
    },
    readOrders: async (input) => {
      const context = await activeContext(activeSessions, browserSessions, input);
      const page = context.pages()[0] ?? await context.newPage();
      if (!input.cursor) await page.goto(sheinOrdersUrl, { waitUntil: "domcontentloaded" });
      if (await expectedStoreStatus(page, input.platformStoreId) !== "connected") {
        throw new StoreRequestError("store_connection_required", "The SHEIN store session needs login.", 409);
      }
      try {
        return parseSheinCommercePage<StoreOrderLine>(
          await page.evaluate(sheinCommerceTableScript("orders", input)),
        );
      } catch (error) {
        throw new StoreRequestError(
          "platform_order_list_unrecognized",
          error instanceof Error ? error.message : "The SHEIN order list could not be read.",
          409,
        );
      }
    },
    readReturns: async (input) => {
      const context = await activeContext(activeSessions, browserSessions, input);
      const page = context.pages()[0] ?? await context.newPage();
      if (!input.cursor) await page.goto(sheinReturnsUrl, { waitUntil: "domcontentloaded" });
      if (await expectedStoreStatus(page, input.platformStoreId) !== "connected") {
        throw new StoreRequestError("store_connection_required", "The SHEIN store session needs login.", 409);
      }
      try {
        return parseSheinCommercePage<StoreReturnCase>(
          await page.evaluate(sheinCommerceTableScript("returns", input)),
        );
      } catch (error) {
        throw new StoreRequestError(
          "platform_return_list_unrecognized",
          error instanceof Error ? error.message : "The SHEIN return list could not be read.",
          409,
        );
      }
    },
    runPublicationStep: async (input) => {
      let page: Page;
      try {
        page = await connectedPublishingPage(activeSessions, browserSessions, input);
      } catch (error) {
        return {
          state: "connection_required",
          verified: false,
          reason: error instanceof Error ? error.message : "The SHEIN store session needs login.",
        };
      }
      await selectCategory(page, input.categoryId);
      const externalStoreId = input.externalStoreId ?? input.storeId;
      const targetId = `cloak:${input.storeId}`;
      const binding = {
        externalStoreId,
        platformStoreId: input.platformStoreId,
        targetId,
        revisionId: input.revisionId,
        productCode: input.productCode,
      };
      const verified = (): BrowserActionResult => ({
        state: "verified",
        verified: true,
        binding,
        identity: {
          storeId: input.storeId,
          attemptId: input.attemptId,
          step: input.step,
          externalStoreId,
          platformStoreId: input.platformStoreId,
          targetId,
          revisionId: input.revisionId,
          productCode: input.productCode,
        },
      });
      if (input.step === "automatic_submission" || input.step === "status_sync") {
        return { state: "result_unknown", verified: false, reason: "Use the dedicated terminal-step handler." };
      }
      if (input.step === "editor_binding") return verified();
      if (input.step === "media_upload") {
        const mediaPaths = publicationMediaPaths(input.content);
        if (!mediaPaths.length) {
          return { state: "mismatch", verified: false, mismatches: ["At least one local product image is required."] };
        }
        const attached = new Set(await page.evaluate(readAttachedMediaNames));
        const missing = mediaPaths.filter((path) => !attached.has(basename(path)));
        if (missing.length) {
          const upload = page.locator("input[type=file]").first();
          if (!await upload.count()) return { state: "mismatch", verified: false, mismatches: ["media-upload"] };
          await upload.setInputFiles(missing);
          await page.waitForTimeout(300);
          const observed = new Set(await page.evaluate(readAttachedMediaNames));
          if (missing.some((path) => !observed.has(basename(path)))) {
            return { state: "mismatch", verified: false, mismatches: ["media-upload"] };
          }
        }
        return verified();
      }
      if (input.step === "sku_verification") {
        const mismatches = await page.evaluate(
          verifySkuFields,
          publicationPayload(input.categoryId, input.content).skus,
        );
        return mismatches.length
          ? { state: "mismatch", verified: false, mismatches }
          : verified();
      }
      if (input.step === "manual_review") {
        const mismatches = await page.evaluate(verifyCriticalSheinFields, criticalPayload(input.content));
        return mismatches.length
          ? { state: "mismatch", verified: false, mismatches }
          : verified();
      }
      const filled = await page.evaluate(
        fillAndVerifySheinForm,
        publicationPayload(input.categoryId, input.content, input.step),
      );
      return filled.verified
        ? verified()
        : { state: "mismatch", verified: false, mismatches: filled.mismatches };
    },
    fillAndVerify: async (input) => {
      let page: Page;
      try {
        page = await connectedPublishingPage(activeSessions, browserSessions, input);
      } catch (error) {
        return {
          state: "connection_required",
          verified: false,
          reason: error instanceof Error ? error.message : "The SHEIN store session needs login.",
        };
      }
      await selectCategory(page, input.categoryId);
      const filled = await page.evaluate(fillAndVerifySheinForm, publicationPayload(input.categoryId, input.content));
      const mismatches = Array.isArray(filled.mismatches) ? filled.mismatches : [];
      const mediaPaths = publicationMediaPaths(input.content);
      if (!mediaPaths.length) mismatches.push("At least one local product image is required.");
      else {
        const attached = new Set(filled.attachedMedia);
        const missing = mediaPaths.filter((path) => !attached.has(basename(path)));
        if (missing.length) {
          const upload = page.locator("input[type=file]").first();
          if (!await upload.count()) mismatches.push("media-upload");
          else {
            await upload.setInputFiles(missing);
            await page.waitForTimeout(300);
            const observed = new Set(await page.evaluate(readAttachedMediaNames));
            if (missing.some((path) => !observed.has(basename(path)))) mismatches.push("media-upload");
          }
        }
      }
      const colorAssignments = publicationMediaColorAssignments(input.content);
      if (colorAssignments.length) {
        mismatches.push(...await page.evaluate(associateSheinMediaColors, colorAssignments));
      }
      if (mismatches.length) {
        return { state: "mismatch", verified: false, mismatches: [...new Set(mismatches)] };
      }
      verifiedAttempts.set(input.attemptId, { page, content: input.content });
      if (input.visible) await page.bringToFront();
      return { state: "verified", verified: true };
    },
    submit: async (input) => {
      const verified = verifiedAttempts.get(input.attemptId);
      if (!verified) return {
        state: "result_unknown",
        reason: "The SHEIN form has not been verified for this publication attempt.",
      };
      const mismatches = await verified.page.evaluate(verifyCriticalSheinFields, criticalPayload(verified.content));
      if (mismatches.length) return {
        state: "result_unknown",
        reason: `SHEIN values changed before submission: ${mismatches.join(", ")}`,
      };
      const button = verified.page.getByRole("button", { name: /^(发布|提交|确认发布|publish|submit)$/i }).first();
      if (!await button.count()) return {
        state: "result_unknown",
        reason: "The SHEIN submit button could not be identified.",
      };
      verifiedAttempts.delete(input.attemptId);
      await button.click();
      await verified.page.waitForTimeout(500);
      return observeSheinPublication(verified.page.url(), await verified.page.locator("body").innerText().catch(() => ""));
    },
    syncStatus: async (input) => {
      const context = await activeContext(activeSessions, browserSessions, input);
      const page = context.pages()[0] ?? await context.newPage();
      return observeSheinPublication(page.url(), await page.locator("body").innerText().catch(() => ""));
    },
    closeAll: async () => {
      await Promise.all([...activeSessions.values()].map(({ context }) => context.close()));
      activeSessions.clear();
      verifiedAttempts.clear();
    },
  };
}

async function connectedPublishingPage(
  activeSessions: Map<string, ActiveSession>,
  browserSessions: StoreBrowserSessions,
  input: StoreBrowserInput,
): Promise<Page> {
  const context = await activeContext(activeSessions, browserSessions, input);
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(sheinSellerHomeUrl, { waitUntil: "domcontentloaded" });
  const status = await expectedStoreStatus(page, input.platformStoreId);
  if (status !== "connected") {
    throw new StoreRequestError(
      status === "store_mismatch" ? "store_identity_mismatch" : "store_connection_required",
      status === "store_mismatch"
        ? "The open SHEIN session belongs to a different store."
        : "The SHEIN store session needs login.",
      409,
    );
  }
  await page.getByText("商品", { exact: true }).first().click();
  await page.waitForTimeout(300);
  await page.getByText("商品发布", { exact: true }).first().click();
  await page.waitForTimeout(800);
  return page;
}

async function selectCategory(page: Page, categoryId: string): Promise<void> {
  const escaped = categoryId.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const category = page.locator(`[data-category-id="${escaped}"]`).first();
  if (await category.count()) {
    await category.click();
    await page.waitForTimeout(500);
  }
}

function extractSheinRules(categoryId: string) {
  const visible = (element: Element) => {
    const html = element as HTMLElement;
    return Boolean(html.offsetWidth || html.offsetHeight || html.getClientRects().length);
  };
  const labelOf = (element: Element) => {
    const id = element.getAttribute("id");
    const explicit = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
    return (explicit?.textContent || element.closest("label")?.textContent ||
      element.getAttribute("aria-label") || element.getAttribute("placeholder") || "").trim();
  };
  const controls = [...document.querySelectorAll("input,textarea,select,[contenteditable=true]")]
    .filter(visible);
  const fields = controls.flatMap((element) => {
    const input = element as HTMLInputElement;
    const label = labelOf(element);
    const id = element.getAttribute("data-field-id") || element.getAttribute("name") || input.id;
    if (!id || !label) return [];
    const select = element instanceof HTMLSelectElement ? element : undefined;
    const optionItems = select ? [...select.options].flatMap((option) => {
      const optionId = option.value || option.textContent?.trim();
      const optionLabel = option.textContent?.trim();
      return optionId && optionLabel ? [{ id: optionId, label: optionLabel }] : [];
    }) : [];
    const control = element instanceof HTMLTextAreaElement ? "textarea"
      : select ? "select"
        : input.type === "number" ? "number"
          : input.type === "radio" ? "radio"
            : input.type === "checkbox" ? "checkbox" : "text";
    const numeric = (value: string | null) => value && Number.isFinite(Number(value))
      ? Number(value) : undefined;
    const minimum = numeric(input.getAttribute("min"));
    const maximum = numeric(input.getAttribute("max"));
    const step = input.getAttribute("step") === "any" ? undefined : numeric(input.getAttribute("step"));
    const constraints = {
      ...(input.minLength >= 0 ? { minLength: input.minLength } : {}),
      ...(input.maxLength >= 0 ? { maxLength: input.maxLength } : {}),
      ...(minimum !== undefined ? { minimum } : {}),
      ...(maximum !== undefined ? { maximum } : {}),
      ...(step !== undefined ? { step } : {}),
      ...(input.pattern ? { pattern: input.pattern } : {}),
    };
    return [{
      id, label, control,
      required: input.required || input.getAttribute("aria-required") === "true" || /\*|必填|required/i.test(label),
      ...(optionItems.length ? {
        options: optionItems.map((option) => option.id),
        optionLabels: Object.fromEntries(optionItems.map((option) => [option.id, option.label])),
      } : {}),
      ...(Object.keys(constraints).length ? { constraints } : {}),
    }];
  });
  const categories = [...document.querySelectorAll("[data-category-id]")].flatMap((node) => {
    const id = node.getAttribute("data-category-id")?.trim();
    const label = node.textContent?.trim();
    return id && label ? [{ id, label }] : [];
  });
  if (!categories.some((category) => category.id === categoryId)) {
    const selected = document.querySelector("[data-category-id][aria-selected=true], [data-category-id].selected");
    const label = selected?.textContent?.trim();
    if (label) categories.push({ id: categoryId, label });
  }
  const axis = (pattern: RegExp, id: string, label: string) => {
    const control = controls.find((element) => pattern.test(labelOf(element)));
    if (!(control instanceof HTMLSelectElement)) return undefined;
    return {
      id, label,
      options: [...control.options].flatMap((option) =>
        option.value && option.textContent?.trim()
          ? [{ id: option.value, label: option.textContent.trim() }]
          : []),
    };
  };
  const variantAxes = [axis(/颜色|color/i, "color", "Color"), axis(/尺码|size/i, "size", "Size")]
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  const pageText = document.body?.innerText || "";
  const dimensions = /(\d{3,5})\s*[x×*]\s*(\d{3,5})\s*(?:px|像素)?/i.exec(pageText);
  const maximumCount = /(?:最多|不超过|max(?:imum)?)\s*(\d{1,2})\s*(?:张|幅|个|images?)/i.exec(pageText)?.[1];
  return {
    categories,
    fields,
    variantAxes,
    media: {
      ...(dimensions ? { minimumWidth: Number(dimensions[1]), minimumHeight: Number(dimensions[2]) } : {}),
      ...(maximumCount ? { maximumCount: Number(maximumCount) } : {}),
    },
  };
}

interface SheinPublicationPayload {
  categoryId: string;
  title: string;
  description: string;
  productCode: string;
  dynamicFields: Record<string, unknown>;
  defaults: Record<string, unknown>;
  variantAxes: Array<Record<string, unknown>>;
  skus: Array<Record<string, unknown>>;
  section?: "basic_information" | "attributes" | "variants" | "sales_package_data";
}

function publicationPayload(
  categoryId: string,
  content: unknown,
  section?: SheinPublicationPayload["section"],
): SheinPublicationPayload {
  const publication = browserRecord(content);
  return {
    categoryId,
    title: browserString(browserRecord(publication.title).value) ?? "",
    description: browserString(browserRecord(publication.description).value) ?? "",
    productCode: browserString(browserRecord(publication.productCode).value) ?? "",
    dynamicFields: browserRecord(publication.dynamicFields),
    defaults: browserRecord(publication.defaults),
    variantAxes: Array.isArray(publication.variantAxes)
      ? publication.variantAxes.filter((item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object")
      : [],
    skus: Array.isArray(publication.skus)
      ? publication.skus.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      : [],
    ...(section ? { section } : {}),
  };
}

function fillAndVerifySheinForm(payload: SheinPublicationPayload) {
  const normalize = (value: unknown) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, "");
  const visible = (element: Element) => {
    const html = element as HTMLElement;
    return Boolean(html.offsetWidth || html.offsetHeight || html.getClientRects().length);
  };
  const labelOf = (element: Element) => {
    const id = element.getAttribute("id");
    const explicit = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
    return (explicit?.textContent || element.closest("label")?.textContent ||
      element.getAttribute("aria-label") || element.getAttribute("placeholder") || "").trim();
  };
  const controls = [...document.querySelectorAll("input,textarea,select,[contenteditable=true]")]
    .filter(visible) as Array<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLElement>;
  const find = (keys: string[], rootControls = controls) => rootControls.find((element) => keys.some((key) =>
    [element.id, element.getAttribute("name"), element.getAttribute("data-field-id"), labelOf(element)]
      .some((candidate) => normalize(candidate).includes(normalize(key)))));
  const readValue = (element: typeof controls[number]) => element.isContentEditable
    ? element.textContent : (element as HTMLInputElement).value;
  const setValue = (element: typeof controls[number] | undefined, value: unknown) => {
    if (!element) return false;
    let expected = String(value ?? "");
    if (element instanceof HTMLSelectElement) {
      const option = [...element.options].find((candidate) =>
        normalize(candidate.value) === normalize(value) || normalize(candidate.textContent) === normalize(value));
      if (!option) return false;
      element.value = option.value;
      expected = option.value;
    } else if (element.isContentEditable) element.textContent = expected;
    else (element as HTMLInputElement).value = expected;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return normalize(readValue(element)) === normalize(expected);
  };
  const mismatches: string[] = [];
  if (!payload.section || payload.section === "basic_information") {
    if (!payload.title || !setValue(find(["商品标题", "标题", "producttitle", "title"]), payload.title)) mismatches.push("title");
    if (!payload.description || !setValue(find(["商品描述", "描述", "description"]), payload.description)) mismatches.push("description");
    if (payload.productCode && !setValue(find(["货号", "productcode"]), payload.productCode)) mismatches.push("productCode");
  }
  if (!payload.section || payload.section === "attributes") {
    for (const [id, rawField] of Object.entries(payload.dynamicFields)) {
      const field = rawField && typeof rawField === "object" ? rawField as Record<string, unknown> : {};
      const value = "value" in field ? field.value : rawField;
      if (value !== "" && value != null && !setValue(find([id]), value === "no-brand" ? "无品牌" : value)) {
        mismatches.push(`field:${id}`);
      }
    }
  }
  if (!payload.section || payload.section === "sales_package_data") {
    for (const [id, value] of Object.entries(payload.defaults)) {
      if (value !== "" && value != null && !setValue(find([id]), value)) mismatches.push(`default:${id}`);
    }
  }
  const enabledSkus = payload.skus.filter((sku) => sku.enabled === true);
  for (const axis of (!payload.section || payload.section === "variants" ? payload.variantAxes : [])) {
    const axisCode = String(axis.axisCode ?? "unknown");
    const platformAttributeId = typeof axis.platformAttributeId === "string" ? axis.platformAttributeId : "";
    const values = Array.isArray(axis.values) ? axis.values.filter((item): item is Record<string, unknown> =>
      Boolean(item) && typeof item === "object") : [];
    if (!platformAttributeId || !values.length) {
      mismatches.push(`variant-axis:${axisCode}`);
      continue;
    }
    const selectedValues = new Set(enabledSkus.flatMap((sku) => Array.isArray(sku.selections)
      ? sku.selections.flatMap((selection) => {
        const item = selection && typeof selection === "object" ? selection as Record<string, unknown> : {};
        return item.axisCode === axisCode && typeof item.valueId === "string" ? [item.valueId] : [];
      })
      : []));
    for (const value of values.filter((item) => selectedValues.has(String(item.valueId ?? "")))) {
      const valueId = String(value.valueId ?? "unknown");
      const platformValueId = typeof value.platformValueId === "string" ? value.platformValueId : "";
      if (!platformValueId) {
        mismatches.push(`variant-value:${axisCode}:${valueId}`);
        continue;
      }
      const escaped = CSS.escape(platformValueId);
      const option = document.querySelector(
        `[data-value-id="${escaped}"],[data-option-id="${escaped}"],input[value="${escaped}"]`,
      ) as HTMLInputElement | null;
      if (!option) {
        mismatches.push(`variant-option:${axisCode}:${valueId}`);
        continue;
      }
      const selected = option.checked || option.getAttribute("aria-checked") === "true" ||
        option.getAttribute("aria-selected") === "true" || option.classList.contains("selected");
      if (!selected) option.click();
    }
  }
  const rows = [...document.querySelectorAll("[data-store-sku],tbody tr")].filter(visible);
  if (!payload.section || payload.section === "sales_package_data") enabledSkus.forEach((sku, index) => {
    const storeSku = String(sku.storeSku ?? "");
    const row = rows.find((candidate) => candidate.getAttribute("data-store-sku") === storeSku) ?? rows[index];
    if (!row) { mismatches.push(`sku:${storeSku}`); return; }
    const rowControls = [...row.querySelectorAll("input,select")] as typeof controls;
    const price = sku.price && typeof sku.price === "object"
      ? (sku.price as Record<string, unknown>).amount : undefined;
    if (!setValue(find(["sku", "商家编码"], rowControls), storeSku)) mismatches.push(`sku:${storeSku}`);
    if (!setValue(find(["price", "价格"], rowControls), price)) mismatches.push(`price:${storeSku}`);
    if (!setValue(find(["inventory", "stock", "库存"], rowControls), sku.inventory)) mismatches.push(`inventory:${storeSku}`);
  });
  const attachedMedia = [...document.querySelectorAll("[data-filename],[data-file-name],img[alt],img[title]")]
    .flatMap((element) => [element.getAttribute("data-filename"), element.getAttribute("data-file-name"),
      element.getAttribute("alt"), element.getAttribute("title")])
    .flatMap((value) => value ? [String(value).split(/[\\/]/).pop() ?? value] : []);
  return { verified: mismatches.length === 0, mismatches, attachedMedia };
}

function verifySkuFields(skus: Array<Record<string, unknown>>) {
  const normalize = (value: unknown) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, "");
  const controlsFor = (row: Element) => [...row.querySelectorAll("input,select")] as HTMLElement[];
  const valueOf = (element: HTMLElement | undefined) => element?.isContentEditable
    ? element.textContent : (element as HTMLInputElement | undefined)?.value;
  const find = (controls: HTMLElement[], pattern: RegExp) => controls.find((element) => pattern.test([
    element.id,
    element.getAttribute("name"),
    element.getAttribute("aria-label"),
    element.getAttribute("placeholder"),
  ].filter(Boolean).join(" ")));
  const rows = [...document.querySelectorAll("[data-store-sku],tbody tr")];
  const enabled = skus.filter((sku) => sku.enabled === true);
  const mismatches: string[] = [];
  if (rows.length < enabled.length) mismatches.push("sku-matrix");
  enabled.forEach((sku, index) => {
    const storeSku = String(sku.storeSku ?? "");
    const row = rows.find((candidate) => candidate.getAttribute("data-store-sku") === storeSku) ?? rows[index];
    if (!row) { mismatches.push(`sku:${storeSku}`); return; }
    const controls = controlsFor(row);
    const price = sku.price && typeof sku.price === "object"
      ? (sku.price as Record<string, unknown>).amount : undefined;
    if (!controls.some((control) => normalize(valueOf(control)) === normalize(storeSku))) {
      mismatches.push(`sku:${storeSku}`);
    }
    if (normalize(valueOf(find(controls, /price|价格/i))) !== normalize(price)) {
      mismatches.push(`price:${storeSku}`);
    }
    if (normalize(valueOf(find(controls, /inventory|stock|库存/i))) !== normalize(sku.inventory)) {
      mismatches.push(`inventory:${storeSku}`);
    }
  });
  return mismatches;
}

function criticalPayload(content: unknown) {
  const publication = publicationPayload("", content);
  return {
    title: publication.title,
    dynamicFields: publication.dynamicFields,
    skus: publication.skus,
  };
}

function verifyCriticalSheinFields(payload: ReturnType<typeof criticalPayload>) {
  const normalize = (value: unknown) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, "");
  const labelOf = (element: Element) => (element.getAttribute("data-field-id") || element.getAttribute("name") ||
    element.getAttribute("aria-label") || element.getAttribute("placeholder") || "").trim();
  const controls = [...document.querySelectorAll("input,textarea,select,[contenteditable=true]")] as Array<HTMLElement>;
  const find = (keys: string[], root = controls) => root.find((element) => keys.some((key) =>
    [element.id, labelOf(element)].some((candidate) => normalize(candidate).includes(normalize(key)))));
  const valueOf = (element: HTMLElement | undefined) => element?.isContentEditable
    ? element.textContent : (element as HTMLInputElement | undefined)?.value;
  const mismatches: string[] = [];
  if (normalize(valueOf(find(["商品标题", "标题", "producttitle", "title"]))) !== normalize(payload.title)) {
    mismatches.push("title");
  }
  for (const [id, rawField] of Object.entries(payload.dynamicFields)) {
    const field = rawField && typeof rawField === "object" ? rawField as Record<string, unknown> : {};
    const expected = "value" in field ? field.value : rawField;
    if (expected !== "" && expected != null &&
      normalize(valueOf(find([id]))) !== normalize(expected === "no-brand" ? "无品牌" : expected)) {
      mismatches.push(`field:${id}`);
    }
  }
  const rows = [...document.querySelectorAll("[data-store-sku],tbody tr")] as HTMLElement[];
  payload.skus.filter((sku) => sku.enabled === true).forEach((sku, index) => {
    const storeSku = String(sku.storeSku ?? "");
    const row = rows.find((candidate) => candidate.getAttribute("data-store-sku") === storeSku) ?? rows[index];
    if (!row) { mismatches.push(`sku:${storeSku}`); return; }
    const rowControls = [...row.querySelectorAll("input,select")] as HTMLElement[];
    const price = sku.price && typeof sku.price === "object"
      ? (sku.price as Record<string, unknown>).amount : undefined;
    if (normalize(valueOf(find(["price", "价格"], rowControls))) !== normalize(price)) mismatches.push(`price:${storeSku}`);
    if (normalize(valueOf(find(["inventory", "stock", "库存"], rowControls))) !== normalize(sku.inventory)) {
      mismatches.push(`inventory:${storeSku}`);
    }
  });
  return mismatches;
}

function publicationMediaPaths(content: unknown): string[] {
  const media = browserRecord(content).media;
  if (!Array.isArray(media)) return [];
  return [...new Set(media.flatMap((item) => {
    const path = browserString(browserRecord(item).assetRef);
    return path ? [path] : [];
  }))];
}

function publicationMediaColorAssignments(
  content: unknown,
): Array<{ fileName: string; colorValueId: string }> {
  const media = browserRecord(content).media;
  if (!Array.isArray(media)) return [];
  return media.flatMap((item) => {
    const assetRef = browserString(browserRecord(item).assetRef);
    const colorValueId = browserString(browserRecord(item).colorValueId);
    return assetRef && colorValueId ? [{ fileName: basename(assetRef), colorValueId }] : [];
  });
}

function readAttachedMediaNames(): string[] {
  return [...document.querySelectorAll("[data-filename],[data-file-name],img[alt],img[title]")]
    .flatMap((element) => [element.getAttribute("data-filename"), element.getAttribute("data-file-name"),
      element.getAttribute("alt"), element.getAttribute("title")])
    .flatMap((value) => value ? [String(value).split(/[\\/]/).pop() ?? value] : []);
}

function associateSheinMediaColors(
  assignments: Array<{ fileName: string; colorValueId: string }>,
): string[] {
  const mismatches: string[] = [];
  for (const assignment of assignments) {
    const media = [...document.querySelectorAll("[data-filename],[data-file-name],img[alt],img[title]")]
      .find((element) => [element.getAttribute("data-filename"), element.getAttribute("data-file-name"),
        element.getAttribute("alt"), element.getAttribute("title")]
        .some((value) => value?.includes(assignment.fileName)));
    const card = media?.closest("[data-media-item],li,article,div");
    if (!card) { mismatches.push(`media:${assignment.fileName}`); continue; }
    const escaped = CSS.escape(assignment.colorValueId);
    const option = card.querySelector(
      `[data-value-id="${escaped}"],[data-option-id="${escaped}"],input[value="${escaped}"]`,
    ) as HTMLInputElement | null;
    if (!option) { mismatches.push(`media-color:${assignment.fileName}`); continue; }
    const selected = option.checked || option.getAttribute("aria-checked") === "true" ||
      option.getAttribute("aria-selected") === "true";
    if (!selected) option.click();
  }
  return mismatches;
}

function observeSheinPublication(_url: string, bodyText: string): PlatformPublicationObservation {
  const platformProductId = /(?:SPU|商品ID|product\s*id)\s*[:：#]?\s*([A-Za-z0-9_-]{5,})/i.exec(bodyText)?.[1];
  if (/审核拒绝|已拒绝|rejected/i.test(bodyText)) return { state: "rejected", ...(platformProductId ? { platformProductId } : {}) };
  if (/发布成功|已上架|销售中|published/i.test(bodyText)) return { state: "published", ...(platformProductId ? { platformProductId } : {}) };
  if (/审核中|处理中|待审核|processing/i.test(bodyText)) return { state: "platform_processing", ...(platformProductId ? { platformProductId } : {}) };
  return bodyText ? { state: "result_unknown", ...(platformProductId ? { platformProductId } : {}) } : { state: "not_found" };
}

function browserRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function browserString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

async function activeContext(
  activeSessions: Map<string, ActiveSession>, browserSessions: StoreBrowserSessions, input: StoreBrowserInput,
): Promise<BrowserContext> {
  if (!input.proxyUrl) {
    throw new StoreRequestError(
      "store_proxy_required",
      "Configure a fixed residential proxy before opening this CloakBrowser store.",
      409,
    );
  }
  const existing = activeSessions.get(input.storeId);
  if (existing) {
    if (existing.profileDirectory !== input.profileDirectory) {
      throw new Error("A store cannot switch browser profiles while its browser is open.");
    }
    if (existing.proxyUrl === input.proxyUrl) return existing.context;
    await existing.context.close();
    activeSessions.delete(input.storeId);
  }
  const context = await browserSessions.openPersistentContext({
    profileDirectory: input.profileDirectory,
    fingerprintSeed: fingerprintSeed(input.platformStoreId),
    visible: input.visible,
    proxyUrl: input.proxyUrl,
  });
  activeSessions.set(input.storeId, {
    context,
    profileDirectory: input.profileDirectory,
    proxyUrl: input.proxyUrl,
  });
  return context;
}

async function waitForExpectedStore(page: Page, platformStoreId: string): Promise<"connected" | "needs_login" | "store_mismatch"> {
  const waitMs = Number(process.env.STORE_LOGIN_WAIT_MS ?? 120_000);
  const deadline = Date.now() + Math.max(0, waitMs);
  let status = await expectedStoreStatus(page, platformStoreId);
  while (status !== "connected" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    status = await expectedStoreStatus(page, platformStoreId);
  }
  return status;
}

async function expectedStoreStatus(page: Page, platformStoreId: string): Promise<"connected" | "needs_login" | "store_mismatch"> {
  const hostname = new URL(page.url()).hostname;
  if (hostname === "sso.geiwohuo.com") return "needs_login";
  const bodyText = await page.locator("body").innerText().catch(() => "");
  if (bodyText.includes(platformStoreId)) return "connected";
  return hostname === "www.geiwohuo.com" || hostname.endsWith(".sheincorp.cn") ? "store_mismatch" : "needs_login";
}

function safeHostname(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

/** 卖家中心可能运行在多个域名下；只要还停在其中一个就不该重新导航。 */
function isSellerHostname(hostname: string): boolean {
  return hostname === "sso.geiwohuo.com" || hostname === "www.geiwohuo.com" ||
    hostname === "sellerhub.shein.com" || hostname.endsWith(".sheincorp.cn") ||
    hostname.endsWith(".shein.com");
}

function showPublishingNotice(input: { platformStoreId: string; title: string }): void {
  const browserDocument = (globalThis as unknown as { document: {
    getElementById(id: string): { remove(): void } | null;
    createElement(tag: string): { id: string; textContent: string | null; style: Record<string, string> };
    body: { append(element: unknown): void };
  } }).document;
  const id = "commerce-assistant-publishing-notice";
  const existing = browserDocument.getElementById(id);
  existing?.remove();
  const notice = browserDocument.createElement("div");
  notice.id = id;
  notice.textContent = `店铺 ${input.platformStoreId}：请发布商品「${input.title}」`;
  Object.assign(notice.style, {
    position: "fixed", zIndex: "2147483647", top: "16px", left: "50%", transform: "translateX(-50%)",
    padding: "12px 20px", borderRadius: "999px", background: "#351b35", color: "white", fontSize: "14px",
  });
  browserDocument.body.append(notice);
}
