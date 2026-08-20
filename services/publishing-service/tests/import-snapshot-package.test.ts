import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import {
  createSnapshotPackage,
  type PackageFiles,
  type SnapshotPackage,
  validJpeg,
} from "../../../tests/support/snapshot-package.js";
import { createPublishingService } from "../src/service.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("offline snapshot package import", () => {
  test("imports a valid package and serves its private original media without collection service", async () => {
    const baseUrl = await startPublishingService();
    const archive = createSnapshotPackage();

    const importResponse = await importPackage(baseUrl, archive, "import-1");

    expect(importResponse.status).toBe(201);
    expect(await importResponse.json()).toEqual({
      importedProductId: "imported-snapshot-1",
      idempotent: false,
    });

    const detailResponse = await fetch(
      `${baseUrl}/v1/imported-products/imported-snapshot-1`,
      { headers: { authorization: "Bearer publishing-secret" } },
    );
    expect(detailResponse.status).toBe(200);
    expect(await detailResponse.json()).toMatchObject({
      importedProductId: "imported-snapshot-1",
      schemaVersion: "1.0.0",
      source: { platform: "1688", productId: "source-product-1" },
      mediaCount: 1,
      verification: "verified",
    });

    const mediaResponse = await fetch(
      `${baseUrl}/v1/imported-products/imported-snapshot-1/assets?ref=${encodeURIComponent("media/main.jpg")}`,
      { headers: { authorization: "Bearer publishing-secret" } },
    );
    expect(mediaResponse.status).toBe(200);
    expect(mediaResponse.headers.get("content-type")).toContain("image/jpeg");
    expect(new Uint8Array(await mediaResponse.arrayBuffer())).toEqual(
      validJpeg,
    );
  });

  test("returns the existing import for duplicate package or idempotency key", async () => {
    const baseUrl = await startPublishingService();
    const archive = createSnapshotPackage();

    await importPackage(baseUrl, archive, "import-1");
    const sameKeyResponse = await importPackage(baseUrl, archive, "import-1");
    const duplicatePackageResponse = await importPackage(baseUrl, archive, "import-2");

    expect(sameKeyResponse.status).toBe(200);
    expect(await sameKeyResponse.json()).toEqual({
      importedProductId: "imported-snapshot-1",
      idempotent: true,
    });
    expect(duplicatePackageResponse.status).toBe(200);
    expect(await duplicatePackageResponse.json()).toEqual({
      importedProductId: "imported-snapshot-1",
      idempotent: true,
    });

    const listResponse = await fetch(`${baseUrl}/v1/imported-products`, {
      headers: { authorization: "Bearer publishing-secret" },
    });
    expect(await listResponse.json()).toEqual({
      items: [
        expect.objectContaining({ importedProductId: "imported-snapshot-1" }),
      ],
    });
  });

  test.each([
    ["absolute asset reference", (manifest: SnapshotPackage) => {
      manifest.assets[0]!.assetRef = "/media/main.jpg";
    }],
    ["remote asset reference", (manifest: SnapshotPackage) => {
      manifest.assets[0]!.assetRef = "https://example.com/main.jpg";
    }],
    ["path traversal", (manifest: SnapshotPackage) => {
      manifest.assets[0]!.assetRef = "media/../main.jpg";
    }],
    ["duplicate asset reference", (manifest: SnapshotPackage) => {
      manifest.assets[1]!.assetRef = "media/main.jpg";
    }],
    ["missing asset file", (_manifest: SnapshotPackage, files: PackageFiles) => {
      delete files["media/main.jpg"];
    }],
    ["mismatched byte size", (manifest: SnapshotPackage) => {
      manifest.assets[0]!.byteSize = 999;
    }],
    ["mismatched sha256", (manifest: SnapshotPackage) => {
      manifest.assets[0]!.sha256 = "0".repeat(64);
    }],
    ["mismatched media type", (manifest: SnapshotPackage) => {
      manifest.assets[0]!.mimeType = "text/plain";
    }],
    ["media bytes that do not match the declared type", (_manifest: SnapshotPackage, files: PackageFiles) => {
      files["media/main.jpg"] = new Uint8Array([1, 2, 3, 4]);
    }],
    ["media dimensions that do not match the bytes", (manifest: SnapshotPackage) => {
      const media = (manifest.snapshot.media as Array<{ width: number }>)[0]!;
      media.width = 9999;
    }],
  ])("rejects a package with %s without retaining an import", async (_name, mutate) => {
    const baseUrl = await startPublishingService();
    const archive = createSnapshotPackage(mutate);

    const response = await importPackage(baseUrl, archive, "invalid-import");

    expect(response.status).toBe(422);
    expect(response.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(await response.json()).toMatchObject({
      code: "invalid_snapshot_package",
      retryable: false,
    });

    const listResponse = await fetch(`${baseUrl}/v1/imported-products`, {
      headers: { authorization: "Bearer publishing-secret" },
    });
    expect(await listResponse.json()).toEqual({ items: [] });
  });
});

async function startPublishingService(): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-import-test-"));
  const service = createPublishingService({
    dataDir,
    token: "publishing-secret",
  });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      await close(service.server);
      service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return baseUrl;
}

function importPackage(
  baseUrl: string,
  archive: Uint8Array,
  idempotencyKey: string,
): Promise<Response> {
  return fetch(`${baseUrl}/v1/imports/snapshot-packages`, {
    method: "POST",
    headers: {
      authorization: "Bearer publishing-secret",
      "content-type": "application/zip",
      "idempotency-key": idempotencyKey,
    },
    body: archive,
  });
}
