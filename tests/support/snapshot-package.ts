import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";

export type PackageFiles = Record<string, Uint8Array>;

export interface SnapshotPackage {
  schemaVersion: "1.0.0";
  packageId: string;
  snapshot: Record<string, unknown>;
  assets: Array<{
    assetRef: string;
    kind: "original-media" | "raw-evidence";
    sha256: string;
    byteSize: number;
    mimeType: string;
  }>;
  createdAt: string;
}

export const validJpeg = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0x04, 0xb0, 0x04, 0xb0, 0,
]);

export function createSnapshotPackage(
  mutate?: (manifest: SnapshotPackage, files: PackageFiles) => void,
): Uint8Array {
  const media = validJpeg;
  const evidence = strToU8('{"source":"fixture"}');
  const files: PackageFiles = {
    "media/main.jpg": media,
    "evidence/source.json": evidence,
  };
  const manifest: SnapshotPackage = {
    schemaVersion: "1.0.0",
    packageId: "package-1",
    snapshot: {
      schemaVersion: "1.0.0",
      snapshotId: "imported-snapshot-1",
      source: {
        platform: "1688",
        productId: "source-product-1",
        canonicalUrl: "https://detail.1688.com/offer/1.html",
        submittedUrl: "https://detail.1688.com/offer/1.html",
        parserVersion: "fixture-1",
      },
      standardCategoryId: "adult-fashion-jewelry.necklace",
      content: { sourceTitle: { language: "zh-CN", text: "Fixture necklace" } },
      media: [
        {
          mediaId: "media-1",
          role: "main",
          sourceUrl: "https://img.1688.com/main.jpg",
          assetRef: "media/main.jpg",
          mimeType: "image/jpeg",
          sha256: sha256(media),
          width: 1200,
          height: 1200,
          byteSize: media.byteLength,
        },
      ],
      jewelry: { itemType: "necklace", normalizedAttributes: [] },
      variants: {
        axes: [],
        skus: [
          {
            sourceSkuId: "sku-1",
            enabled: true,
            selections: [],
            mediaIds: ["media-1"],
          },
        ],
      },
      sourceAttributes: [],
      qualityIssues: [],
      evidence: {
        rawDocuments: [
          {
            evidenceId: "evidence-1",
            kind: "json",
            assetRef: "evidence/source.json",
            sha256: sha256(evidence),
          },
        ],
      },
      capturedAt: "2026-08-20T00:00:00.000Z",
    },
    assets: [
      {
        assetRef: "media/main.jpg",
        kind: "original-media",
        sha256: sha256(media),
        byteSize: media.byteLength,
        mimeType: "image/jpeg",
      },
      {
        assetRef: "evidence/source.json",
        kind: "raw-evidence",
        sha256: sha256(evidence),
        byteSize: evidence.byteLength,
        mimeType: "application/json",
      },
    ],
    createdAt: "2026-08-20T00:00:00.000Z",
  };

  mutate?.(manifest, files);
  return zipSync({
    "manifest.json": strToU8(JSON.stringify(manifest)),
    ...files,
  });
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
