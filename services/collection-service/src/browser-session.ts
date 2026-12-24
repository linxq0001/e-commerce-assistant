import { join, resolve } from "node:path";
import {
  launchManagedCloakBrowserContext,
  resolvePinnedChromiumVersion,
} from "@commerce/service-runtime";
import { launchPersistentContext } from "cloakbrowser";
import type { BrowserContext } from "playwright-core";
import type { PackageParameters } from "./package-parameters.js";
import type { StandardCategoryId } from "./standard-categories.js";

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
  readonly parserVersion?: string;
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

export class SourceLoginRequiredError extends Error {
  constructor(
    readonly platform: SourcePlatform,
    readonly recoveryUrl?: string,
  ) {
    super(`The ${platform} collection connection needs login.`);
  }
}

export const pinnedCloakBrowser = {
  wrapperVersion: "0.5.8",
  playwrightCoreVersion: "1.62.1",
  chromiumVersion: resolvePinnedChromiumVersion(),
} as const;

const profileFingerprintSeeds: Record<SourcePlatform, string> = {
  "1688": "168801",
  shein: "539112",
  aliexpress: "746203",
};

export function createCloakBrowserSessionBoundary(): BrowserSessionBoundary {
  return {
    openPersistentContext: ({ platform, profileDirectory, visible }) =>
      launchManagedCloakBrowserContext(
        () =>
          launchPersistentContext({
            userDataDir: profileDirectory,
            headless: !visible,
            args: [`--fingerprint=${profileFingerprintSeeds[platform]}`],
            browserVersion: pinnedCloakBrowser.chromiumVersion,
            releaseChannel: "stable",
            humanize: true,
          }),
        { owner: `collection:${platform}` },
      ),
  };
}

export function collectionProfileDirectory(
  dataDir: string,
  platform: SourcePlatform,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const configuredBaseDir = environment.BROWSER_PROFILE_DIR?.trim();
  if (configuredBaseDir) {
    return resolve(configuredBaseDir, platform);
  }
  return join(dataDir, "profiles", platform);
}
