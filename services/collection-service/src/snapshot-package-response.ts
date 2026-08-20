import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { strToU8, zipSync } from "fflate";
import type { CollectionConnectionDependencies } from "./collection-connections.js";
import { readSnapshotAsset } from "./snapshot-builder.js";
import type { getSnapshotPackageData } from "./shared-product-store.js";

export function sendSnapshotPackage(
  response: ServerResponse,
  packageData: NonNullable<ReturnType<typeof getSnapshotPackageData>>,
  dependencies: CollectionConnectionDependencies,
) {
  const manifestAssets = packageData.assets.map((asset) => ({
    assetRef: asset.assetRef,
    kind: asset.kind,
    sha256: asset.sha256,
    byteSize: asset.byteSize,
    mimeType: asset.mimeType,
  }));
  const manifest = {
    schemaVersion: "1.0.0",
    packageId: randomUUID(),
    snapshot: packageData.snapshot,
    ...(packageData.supersedesSnapshotId
      ? { supersedesSnapshotId: packageData.supersedesSnapshotId }
      : {}),
    assets: manifestAssets,
    createdAt: dependencies.now().toISOString(),
  };
  const files: Record<string, Uint8Array> = {
    "manifest.json": strToU8(JSON.stringify(manifest)),
  };
  for (const asset of packageData.assets) {
    files[asset.assetRef] = readSnapshotAsset(
      dependencies.dataDir,
      asset.storagePath,
    );
  }
  response.writeHead(200, {
    "content-type": "application/zip",
    "content-disposition": `attachment; filename="snapshot-${packageData.snapshotId}.zip"`,
  });
  response.end(zipSync(files));
}
