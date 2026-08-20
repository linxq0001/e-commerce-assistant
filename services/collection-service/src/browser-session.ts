import { join } from "node:path";
import { launchPersistentContext } from "cloakbrowser";
import type { BrowserContext } from "playwright-core";

export const sourcePlatforms = ["1688", "shein", "aliexpress"] as const;
export type SourcePlatform = (typeof sourcePlatforms)[number];

export interface BrowserSessionBoundary {
  openPersistentContext(options: {
    platform: SourcePlatform;
    profileDirectory: string;
    visible: boolean;
  }): Promise<BrowserContext>;
}

export interface CapturedMediaCandidate {
  url: string;
  role: "main" | "gallery" | "detail" | "sku";
  width: number;
  height: number;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  body: Uint8Array;
  logicalId?: string;
}

export interface CapturedProduct {
  productId: string;
  canonicalUrl: string;
  title: { language: string; text: string };
  sourceCategory?: { id?: string | null; name: string; path: string[] };
  standardCategoryId?:
    | "adult-fashion-jewelry.necklace"
    | "adult-fashion-jewelry.earring"
    | "adult-fashion-jewelry.bracelet"
    | "adult-fashion-jewelry.ring";
  attributes: Array<{
    attributeId?: string | null;
    name: string;
    valueId?: string | null;
    value: string;
  }>;
  variants: {
    axes: Array<{
      code: string;
      values: Array<{ valueId: string; label: string }>;
    }>;
    skus: Array<{
      sourceSkuId: string;
      enabled: boolean;
      selections: Array<{ axisCode: string; valueId: string }>;
      mediaCandidateIndexes?: number[];
    }>;
  };
  priceCandidates: Array<{
    amount: string;
    currency: string;
    executable: boolean;
    discounted?: boolean;
  }>;
  mediaCandidates: CapturedMediaCandidate[];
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
  readonly parserVersion?: string;
  connect(context: BrowserContext): Promise<"connected" | "needs_login">;
  captureProduct(context: BrowserContext, url: string): Promise<CapturedProduct>;
  discoverProducts(
    context: BrowserContext,
    url: string,
    cursor?: string,
  ): Promise<DiscoveredProducts>;
}

export class SourceLoginRequiredError extends Error {
  constructor(readonly platform: SourcePlatform) {
    super(`The ${platform} collection connection needs login.`);
  }
}

export const pinnedCloakBrowser = {
  wrapperVersion: "0.5.8",
  playwrightCoreVersion: "1.62.1",
  chromiumVersion: "146.0.7680.177.5",
} as const;

export function createCloakBrowserSessionBoundary(): BrowserSessionBoundary {
  return {
    openPersistentContext: ({ profileDirectory, visible }) =>
      launchPersistentContext({
        userDataDir: profileDirectory,
        headless: !visible,
        browserVersion: pinnedCloakBrowser.chromiumVersion,
        releaseChannel: "stable",
        humanize: true,
      }),
  };
}

export function collectionProfileDirectory(
  dataDir: string,
  platform: SourcePlatform,
): string {
  return join(dataDir, "profiles", platform);
}
