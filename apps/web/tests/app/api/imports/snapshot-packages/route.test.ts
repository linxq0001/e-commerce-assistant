import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { GET as getImportedAsset } from "../../../../../src/app/api/imported-products/[importedProductId]/assets/route.js";
import { POST } from "../../../../../src/app/api/imports/snapshot-packages/route.js";
import { createPublishingService } from "../../../../../../../services/publishing-service/src/service.js";
import { close, listen } from "../../../../../../../tests/support/http-service.js";
import {
  createSnapshotPackage,
  validJpeg,
} from "../../../../../../../tests/support/snapshot-package.js";

const resources: Array<{ close: () => Promise<void> }> = [];
const originalPublishingServiceUrl = process.env.PUBLISHING_SERVICE_URL;
const originalPublishingServiceToken = process.env.PUBLISHING_SERVICE_TOKEN;

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
  restoreEnvironment("PUBLISHING_SERVICE_URL", originalPublishingServiceUrl);
  restoreEnvironment("PUBLISHING_SERVICE_TOKEN", originalPublishingServiceToken);
});

describe("snapshot package import route", () => {
  test("forwards a browser upload to publishing and proxies its imported original media", async () => {
    const baseUrl = await startPublishingService();
    process.env.PUBLISHING_SERVICE_URL = baseUrl;
    process.env.PUBLISHING_SERVICE_TOKEN = "publishing-secret";
    const formData = new FormData();
    formData.set(
      "snapshotPackage",
      new Blob([createSnapshotPackage()], { type: "application/zip" }),
      "snapshot.zip",
    );

    const importResponse = await POST(
      new Request("http://web.test/api/imports/snapshot-packages", {
        method: "POST",
        body: formData,
      }),
    );
    expect(importResponse.status).toBe(303);
    expect(importResponse.headers.get("location")).toBe(
      "http://web.test/imports?imported=1&importedProductId=imported-snapshot-1",
    );

    const assetResponse = await getImportedAsset(
      new Request(
        "http://web.test/api/imported-products/imported-snapshot-1/assets?ref=media%2Fmain.jpg",
      ),
      { params: Promise.resolve({ importedProductId: "imported-snapshot-1" }) },
    );
    expect(assetResponse.status).toBe(200);
    expect(assetResponse.headers.get("content-type")).toContain("image/jpeg");
    expect(new Uint8Array(await assetResponse.arrayBuffer())).toEqual(validJpeg);
  });
});

async function startPublishingService(): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "web-import-route-test-"));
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

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}
