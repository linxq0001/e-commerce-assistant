import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { productMediaDir } from "@commerce/service-runtime";
import { close, listen } from "../../../tests/support/http-service.js";
import {
  readOrFetchCollectedResource,
  syncCollectedMediaToRemote,
  writeCollectedMediaBlob,
} from "../src/collected-product-store.js";
import { createCollectionService } from "../src/service.js";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(cleanups.splice(0).map((fn) => fn()));
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createTempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "eca-resource-cache-"));
  tempDirs.push(dir);
  return dir;
}

describe("readOrFetchCollectedResource", () => {
  test("returns local disk file directly without calling fetch", async () => {
    const dataDir = createTempDataDir();
    const storagePath = "resources/prod-1/skc/unassigned/images/img1.jpg";
    const filePath = join(productMediaDir(dataDir), storagePath);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, new Uint8Array([1, 2, 3, 4]));

    const fetchMock = vi.fn<typeof fetch>();
    const result = await readOrFetchCollectedResource(
      dataDir,
      storagePath,
      "https://cbu01.alicdn.com/img/example.jpg",
      fetchMock,
    );

    expect(new Uint8Array(result)).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("fetches from sourceUrl when missing on disk, caches it, and hits disk on next read", async () => {
    const dataDir = createTempDataDir();
    const storagePath = "resources/prod-2/skc/unassigned/images/img2.jpg";
    const remoteBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(remoteBytes, { status: 200, headers: { "content-type": "image/jpeg" } }),
    );

    const first = await readOrFetchCollectedResource(
      dataDir,
      storagePath,
      "https://cbu01.alicdn.com/img/example2.jpg",
      fetchMock,
    );
    expect(first).toEqual(remoteBytes);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const cachedPath = join(productMediaDir(dataDir), storagePath);
    expect(new Uint8Array(readFileSync(cachedPath))).toEqual(remoteBytes);

    const second = await readOrFetchCollectedResource(
      dataDir,
      storagePath,
      "https://cbu01.alicdn.com/img/example2.jpg",
      fetchMock,
    );
    expect(new Uint8Array(second)).toEqual(remoteBytes);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("writeCollectedMediaBlob validates storagePath and rejects traversal", () => {
    const dataDir = createTempDataDir();
    const bytes = new Uint8Array([9, 8, 7]);
    const saved = writeCollectedMediaBlob(
      dataDir,
      "resources/prod-3/skc/red/images/abc.jpg",
      bytes,
    );
    expect(saved).toEqual({
      storagePath: "resources/prod-3/skc/red/images/abc.jpg",
      byteSize: 3,
    });
    expect(() => writeCollectedMediaBlob(dataDir, "../escape.jpg", bytes)).toThrow();
    expect(() => writeCollectedMediaBlob(dataDir, "resources/../../escape.jpg", bytes)).toThrow();
  });

  test("POST /v1/internal/media-cache enforces X-Internal-Token and caches uploaded media for remote workers", async () => {
    vi.stubEnv("INTERNAL_API_TOKEN", "internal-secret");
    const serverDataDir = createTempDataDir();
    const service = await createCollectionService({
      dataDir: serverDataDir,
      token: "collection-secret",
    });
    const baseUrl = await listen(service.server);
    cleanups.push(async () => {
      await close(service.server);
      await service.close();
    });

    const storagePath = "resources/prod-remote/skc/black/images/main.png";
    const imageBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

    const unauthorized = await fetch(`${baseUrl}/v1/internal/media-cache`, {
      method: "POST",
      headers: {
        authorization: "Bearer collection-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        items: [{ storagePath, base64: Buffer.from(imageBytes).toString("base64") }],
      }),
    });
    expect(unauthorized.status).toBe(401);

    const uploadedCount = await syncCollectedMediaToRemote(
      [{ storagePath, body: imageBytes }],
      {
        baseUrl,
        token: "collection-secret",
        internalToken: "internal-secret",
      },
    );
    expect(uploadedCount).toBe(1);

    const fetchMock = vi.fn<typeof fetch>();
    const readBack = await readOrFetchCollectedResource(
      serverDataDir,
      storagePath,
      null,
      fetchMock,
    );
    expect(new Uint8Array(readBack)).toEqual(imageBytes);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
