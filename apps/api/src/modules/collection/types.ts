import type { PackageParameters } from "./package-parameters.js";
import type { StandardCategoryId } from "./standard-categories.js";

export const sourcePlatforms = ["1688", "shein", "aliexpress"] as const;
export type SourcePlatform = (typeof sourcePlatforms)[number];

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
