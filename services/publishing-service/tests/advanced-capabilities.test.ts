import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { close, listen } from "../../../tests/support/http-service.js";
import { createSnapshotPackage } from "../../../tests/support/snapshot-package.js";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";

const resources: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(resources.splice(0).map((item) => item.close())));

describe("publishing administration capabilities", () => {
  test("imports only from the configured collection service", async () => {
    const archive = createSnapshotPackage();
    const collection = createServer((request, response) => {
      expect(request.url).toBe("/v1/product-snapshots/snapshot-1/snapshot-package");
      expect(request.headers.authorization).toBe("Bearer collection-secret");
      response.writeHead(200, { "content-type": "application/zip" });
      response.end(archive);
    });
    const collectionBaseUrl = await listen(collection);
    resources.push({ close: () => close(collection) });
    const baseUrl = await startService({
      collectionService: { baseUrl: collectionBaseUrl, token: "collection-secret" },
    });

    const imported = await request(baseUrl, "/v1/imports/collection-snapshot", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "remote-1" },
      body: JSON.stringify({ snapshotId: "snapshot-1" }),
    });

    expect(imported.status).toBe(201);
    expect(await imported.json()).toMatchObject({ importedProductId: "imported-snapshot-1" });
  });

  test("keeps AI suggestions separate until the user accepts one", async () => {
    const generate = vi.fn(async () => ({
      title: "Classic necklace",
      description: "A timeless fashion necklace.",
    }));
    const baseUrl = await startService({ ai: { generate } });
    const draftId = await createDraft(baseUrl);

    const suggestion = await request(baseUrl, `/v1/drafts/${draftId}/ai-suggestions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields: ["title", "description"] }),
    });
    expect(suggestion.status).toBe(201);
    const candidate = await suggestion.json() as { suggestionId: string };
    const unchanged = await request(baseUrl, `/v1/drafts/${draftId}`);
    expect(await unchanged.json()).toMatchObject({ revision: { version: 1 } });

    const accepted = await request(
      baseUrl,
      `/v1/drafts/${draftId}/ai-suggestions/${candidate.suggestionId}/accept`,
      { method: "POST" },
    );
    expect(accepted.status).toBe(201);
    expect(await accepted.json()).toMatchObject({ revision: { version: 2 } });
    expect(generate).toHaveBeenCalledOnce();
  });

  test("offers explicit AI suggestions for both target platforms", async () => {
    const generate = vi.fn(async () => ({
      title: "Classic necklace",
      description: "A timeless fashion necklace.",
    }));
    const baseUrl = await startService({ ai: { generate } });

    for (const [key, platform] of [
      ["ali-ai", "aliexpress-global"],
      ["shein-ai", "shein-us-marketplace"],
    ] as const) {
      const draftId = await createDraft(baseUrl, key, platform);
      const suggestion = await request(baseUrl, `/v1/drafts/${draftId}/ai-suggestions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fields: ["title", "description"] }),
      });
      expect(suggestion.status).toBe(201);
      const { suggestionId } = await suggestion.json() as { suggestionId: string };
      const accepted = await request(
        baseUrl,
        `/v1/drafts/${draftId}/ai-suggestions/${suggestionId}/accept`,
        { method: "POST" },
      );
      expect(await accepted.json()).toMatchObject({ revision: { version: 2 } });
    }
    expect(generate).toHaveBeenCalledTimes(2);
  });

  test("preserves a draft when AI is unavailable or proposes an unsupported fact", async () => {
    const unavailableBaseUrl = await startService();
    const unavailableDraftId = await createDraft(unavailableBaseUrl);
    const unavailable = await request(
      unavailableBaseUrl,
      `/v1/drafts/${unavailableDraftId}/ai-suggestions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fields: ["description"] }),
      },
    );
    expect(unavailable.status).toBe(409);
    expect(await unavailable.json()).toMatchObject({ code: "ai_unavailable" });

    const unsafeBaseUrl = await startService({ ai: { generate: async () => ({
      title: "Brass necklace",
      description: "A polished fashion necklace.",
    }) } });
    const unsafeDraftId = await createDraft(unsafeBaseUrl);
    const unsafe = await request(unsafeBaseUrl, `/v1/drafts/${unsafeDraftId}/ai-suggestions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields: ["title", "description"] }),
    });
    expect(unsafe.status).toBe(409);
    expect(await unsafe.json()).toMatchObject({ code: "ai_unsupported_compliance_claim" });
    const unchanged = await request(unsafeBaseUrl, `/v1/drafts/${unsafeDraftId}`);
    expect(await unchanged.json()).toMatchObject({ revision: { version: 1 } });

    const failingBaseUrl = await startService({ ai: { generate: async () => {
      throw new Error("authorization=Bearer browser-secret profile=/private/account");
    } } });
    const failingDraftId = await createDraft(failingBaseUrl);
    const failed = await request(failingBaseUrl, `/v1/drafts/${failingDraftId}/ai-suggestions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields: ["description"] }),
    });
    expect(failed.status).toBe(409);
    const problem = JSON.stringify(await failed.json());
    expect(problem).toContain("ai_generation_failed");
    expect(problem).not.toMatch(/browser-secret|private\/account/);
    const preserved = await request(failingBaseUrl, `/v1/drafts/${failingDraftId}`);
    expect(await preserved.json()).toMatchObject({ revision: { version: 1 } });
  });

  test("backs up business data without profiles and records redacted operations", async () => {
    const baseUrl = await startService();
    await createDraft(baseUrl);

    const backup = await request(baseUrl, "/v1/backups", { method: "POST" });
    expect(backup.status).toBe(200);
    const archive = new Uint8Array(await backup.arrayBuffer());
    const files = unzipSync(archive);
    expect(Object.keys(files)).toContain("database.sqlite");
    expect(Object.keys(files).some((path) => path.startsWith("profiles/"))).toBe(false);

    const operations = await request(baseUrl, "/v1/operations");
    expect(operations.status).toBe(200);
    const serialized = JSON.stringify(await operations.json());
    expect(serialized).not.toContain("publishing-secret");
    expect(serialized).not.toContain("profiles/");
    expect(serialized).toContain("snapshot_imported");
    expect(serialized).toContain("products_claimed");

    const restoredBaseUrl = await startService();
    const damagedFiles = unzipSync(archive);
    const damagedDatabase = damagedFiles["database.sqlite"]!.slice();
    damagedDatabase[0] = damagedDatabase[0]! ^ 0xff;
    damagedFiles["database.sqlite"] = damagedDatabase;
    const damaged = await request(restoredBaseUrl, "/v1/restores", {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: zipSync(damagedFiles),
    });
    expect(damaged.status).toBe(422);

    const incompatibleFiles = unzipSync(archive);
    const manifest = JSON.parse(strFromU8(incompatibleFiles["manifest.json"]!)) as {
      schemaVersion: string;
    };
    manifest.schemaVersion = "2.0.0";
    incompatibleFiles["manifest.json"] = strToU8(JSON.stringify(manifest));
    const incompatible = await request(restoredBaseUrl, "/v1/restores", {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: zipSync(incompatibleFiles),
    });
    expect(incompatible.status).toBe(422);
    expect(await (await request(restoredBaseUrl, "/v1/imported-products")).json())
      .toMatchObject({ items: [] });

    const restored = await request(restoredBaseUrl, "/v1/restores", {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: archive,
    });
    expect(restored.status).toBe(200);
    const products = await request(restoredBaseUrl, "/v1/imported-products");
    expect(await products.json()).toMatchObject({
      items: [expect.objectContaining({ importedProductId: "imported-snapshot-1" })],
    });
  });

  test("filters operation records by service, type, time, and result", async () => {
    const baseUrl = await startService();
    await createDraft(baseUrl);

    const operations = await request(
      baseUrl,
      "/v1/operations?service=publishing&action=products_claimed&from=2020-01-01T00%3A00%3A00.000Z&to=2030-01-01T00%3A00%3A00.000Z&result=succeeded",
    );

    expect(operations.status).toBe(200);
    expect(await operations.json()).toMatchObject({ items: [expect.objectContaining({
      service: "publishing",
      action: "products_claimed",
      result: "succeeded",
      targetType: "claim_batch",
    })] });
  });
});

interface StartOptions {
  collectionService?: { baseUrl: string; token: string };
  ai?: { generate: () => Promise<{ title: string; description: string }> };
}

async function startService(options: StartOptions = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-advanced-"));
  const adapter: PublishingPlatformAdapter = {
    platform: "aliexpress-global",
    connect: vi.fn(async () => "connected" as const),
    readRules: vi.fn(async () => ({
      parserVersion: "ali-1",
      categories: [{ id: "necklaces", label: "Necklaces" }],
      fields: [{ id: "brand", required: true, options: ["no-brand"] }],
      media: { minimumWidth: 1000, minimumHeight: 1000 },
    })),
    fillAndVerify: vi.fn(async () => ({ verified: true })),
    submit: vi.fn(async () => ({ state: "platform_processing" as const })),
    syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
  };
  const unavailable: PublishingPlatformAdapter = { ...adapter, platform: "shein-us-marketplace" };
  const service = createPublishingService({
    dataDir,
    token: "publishing-secret",
    adapters: {
      "aliexpress-global": adapter,
      "shein-us-marketplace": unavailable,
    },
    randomInventory: () => 150,
    ...options,
  });
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    await close(service.server);
    service.close();
    await rm(dataDir, { recursive: true, force: true });
  } });
  return baseUrl;
}

async function createDraft(
  baseUrl: string,
  key = "1",
  platform: PublishingPlatformAdapter["platform"] = "aliexpress-global",
): Promise<string> {
  const importedProductId = `imported-snapshot-${key}`;
  await request(baseUrl, "/v1/imports/snapshot-packages", {
    method: "POST",
    headers: { "content-type": "application/zip", "idempotency-key": `import-${key}` },
    body: createSnapshotPackage(key === "1" ? undefined : (manifest) => {
      manifest.packageId = `package-${key}`;
      manifest.snapshot.snapshotId = importedProductId;
      (manifest.snapshot.source as { productId: string }).productId = `source-${key}`;
    }),
  });
  const store = await request(baseUrl, "/v1/target-stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": `store-${key}` },
    body: JSON.stringify({ name: `store-${key}`, platform }),
  });
  const { storeId } = await store.json() as { storeId: string };
  await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
  await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ categoryId: "necklaces" }),
  });
  const claim = await request(baseUrl, "/v1/claims", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": `claim-${key}` },
    body: JSON.stringify({ targets: [{
      importedProductId, storeId, categoryId: "necklaces",
    }] }),
  });
  const body = await claim.json() as { items: Array<{ draftId: string }> };
  return body.items[0]!.draftId;
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer publishing-secret", ...init?.headers },
  });
}
