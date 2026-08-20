export type TargetPlatform = "aliexpress-global" | "shein-us-marketplace";

export interface PlatformRuleSet {
  parserVersion: string;
  categories: Array<{ id: string; label: string }>;
  fields: Array<{
    id: string;
    required: boolean;
    options?: string[];
    conditions?: Array<{ fieldId: string; equals: string }>;
  }>;
  media?: { minimumWidth?: number; minimumHeight?: number };
}

export interface PublishingPlatformAdapter {
  platform: TargetPlatform;
  connect(input: {
    storeId: string;
    profileDirectory: string;
    visible: boolean;
    maxPages: 2;
  }): Promise<"connected" | "needs_login">;
  readRules(input: {
    storeId: string;
    profileDirectory: string;
    categoryId: string;
    maxPages: 2;
  }): Promise<PlatformRuleSet>;
  fillAndVerify(input: {
    storeId: string;
    profileDirectory: string;
    categoryId: string;
    content: unknown;
    maxPages: 2;
  }): Promise<{ verified: boolean; mismatches?: string[] }>;
  submit(input: {
    storeId: string;
    profileDirectory: string;
    maxPages: 2;
  }): Promise<PlatformPublicationObservation>;
  syncStatus(input: {
    storeId: string;
    profileDirectory: string;
    platformProductId?: string;
    storeSkus: string[];
    title: string;
    submittedAt?: string;
    maxPages: 2;
  }): Promise<PlatformPublicationObservation | { state: "not_found" }>;
}

export interface PlatformPublicationObservation {
  state: "platform_processing" | "published" | "rejected" | "result_unknown";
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
    fillAndVerify: async () => ({ verified: false, mismatches: ["Platform unavailable"] }),
    submit: async () => ({ state: "result_unknown" }),
    syncStatus: async () => ({ state: "not_found" }),
  });
  return {
    "aliexpress-global": create("aliexpress-global"),
    "shein-us-marketplace": create("shein-us-marketplace"),
  };
}
