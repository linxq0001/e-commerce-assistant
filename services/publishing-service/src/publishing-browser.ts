import type { BrowserExecutionIdentity, PublicationStep } from "@commerce/publishing-contracts";

export type TargetPlatform = "aliexpress-global" | "shein-us-marketplace";

export interface PlatformCategoryCatalog {
  parserVersion: string;
  /** 发布页类目树被展开次数或节点上限截断时为 true。 */
  truncated?: boolean;
  /** 本次读取到的节点数量。 */
  nodeCount?: number;
  /** 类目树读取来源：页面内存数据、DOM 展开或两者合并。 */
  source?: string;
  categories: Array<{
    id: string;
    label: string;
    leaf?: boolean;
    path?: Array<{ id?: string; label: string }>;
  }>;
}

export interface PlatformRuleSet {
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
  media?: { minimumWidth?: number; minimumHeight?: number; maximumCount?: number };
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
}

export interface BrowserChallenge {
  challengeId: string;
  kind: "local_file_upload";
  message: string;
  screenshotFilePath?: string;
  expiresAt: string;
}

/** 首次进入编辑器时由店铺服务返回的浏览器执行绑定。 */
export interface BrowserBinding {
  externalStoreId: string;
  platformStoreId: string;
  targetId: string;
  revisionId: string;
  productCode: string;
}

export interface BrowserActionResult {
  verified: boolean;
  state?: "verified" | "mismatch" | "identity_mismatch" | "connection_required" |
    "authorization_required" | "result_unknown" | "upload_busy" | "provider_busy" |
    "resource_timeout" | "progressed" | "submission_rejected" |
    "platform_processing" | "published" | "rejected" | "not_found";
  mismatches?: string[];
  reason?: string;
  challenge?: BrowserChallenge;
  binding?: BrowserBinding;
  identity?: BrowserExecutionIdentity;
  expectedIdentity?: Partial<BrowserExecutionIdentity>;
  observedIdentity?: Partial<BrowserExecutionIdentity>;
  platformProductId?: string;
  mediaUpload?: import("@commerce/publishing-contracts").MediaUploadProgress;
  firstListingPads?: import("@commerce/publishing-contracts").FirstListingPad[];
  firstListingGalleries?: import("@commerce/publishing-contracts").FirstListingTarget["galleries"];
}

export interface PlatformCategorySuggestion {
  categoryId: string;
  order?: number;
  vote?: number;
}

export interface PublishingPlatformAdapter {
  platform: TargetPlatform;
  connect(input: {
    storeId: string;
    platformStoreId: string;
    profileDirectory: string;
    visible: boolean;
    maxPages: 2;
  }): Promise<"connected" | "needs_login" | "store_mismatch">;
  readRules(input: {
    storeId: string;
    platformStoreId: string;
    profileDirectory: string;
    categoryId: string;
    /** catalog 只用于采集类目字段方案，不限制在已支持的发布类目范围内。 */
    scope?: "publication" | "catalog";
    apiOnly?: boolean;
    /** 采集时提供本地类目树里的类目名称。 */
    categoryLabel?: string;
    maxPages: 2;
  }): Promise<PlatformRuleSet>;
  readCategoryCatalog?(input: {
    storeId: string;
    platformStoreId: string;
    profileDirectory: string;
    maxPages: 2;
  }): Promise<PlatformCategoryCatalog>;
  suggestCategories?(input: {
    storeId: string;
    url?: string;
    imagePath?: string;
    productInfo?: string;
  }): Promise<PlatformCategorySuggestion[]>;
  fillAndVerify(input: {
    attemptId?: string;
    storeId: string;
    platformStoreId: string;
    profileDirectory: string;
    categoryId: string;
    content: unknown;
    /** 认领时固定的草稿修订，用来建立并核对浏览器执行绑定。 */
    revisionId?: string;
    /** 采集商品货号，用来核对同一店铺内不会串填商品。 */
    productCode?: string;
    maxPages: 2;
    submissionMode?: "manual" | "automatic";
  }): Promise<BrowserActionResult>;
  runPublicationStep?(input: {
    reviewBatch?: { id: string; spus: string[] };
    openApiTarget?: string;
    mediaReceipts?: Record<string, string>;
    mediaBatchSize?: number;
    attemptId: string;
    step: PublicationStep;
    storeId: string;
    platformStoreId: string;
    profileDirectory: string;
    categoryId: string;
    content: unknown;
    revisionId: string;
    productCode: string;
    maxPages: 2;
    submissionMode: "manual" | "automatic";
    platformProductId?: string;
    storeSkus?: string[];
    title?: string;
    submittedAt?: string;
  }): Promise<BrowserActionResult>;
  submit(input: {
    attemptId?: string;
    storeId: string;
    platformStoreId: string;
    profileDirectory: string;
    maxPages: 2;
    revisionId?: string;
    productCode?: string;
  }): Promise<PlatformPublicationObservation>;
  confirmAuthorization?(input: {
    storeId: string;
    platformStoreId: string;
    profileDirectory: string;
    challengeId: string;
    maxPages: 2;
  }): Promise<BrowserActionResult>;
  syncStatus(input: {
    storeId: string;
    platformStoreId: string;
    profileDirectory: string;
    platformProductId?: string;
    storeSkus: string[];
    title: string;
    submittedAt?: string;
    maxPages: 2;
  }): Promise<PlatformPublicationObservation | { state: "not_found" }>;
}

export interface PlatformPublicationObservation {
  state: "platform_processing" | "published" | "rejected" | "result_unknown" | "provider_busy";
  platformProductId?: string;
  reason?: string;
}

export type PublishingAdapters = Record<TargetPlatform, PublishingPlatformAdapter>;

export function unavailablePublishingAdapters(): PublishingAdapters {
  const create = (platform: TargetPlatform): PublishingPlatformAdapter => ({
    platform,
    connect: async () => "needs_login",
    readRules: async () => {
      throw new Error("The target platform page is unavailable.");
    },
    readCategoryCatalog: async () => {
      throw new Error("The target platform page is unavailable.");
    },
    fillAndVerify: async () => ({ verified: false, mismatches: ["Platform unavailable"] }),
    submit: async () => ({ state: "result_unknown" }),
    syncStatus: async () => ({ state: "not_found" }),
    confirmAuthorization: async () => ({
      verified: false,
      state: "mismatch",
      mismatches: ["Browser authorization is unavailable"],
    }),
  });
  return {
    "aliexpress-global": create("aliexpress-global"),
    "shein-us-marketplace": create("shein-us-marketplace"),
  };
}
