import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BrowserContext } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type {
  BrowserSessionBoundary,
  CollectionSourceAdapter,
  SourcePlatform,
} from "../src/browser-session.js";
import { createCollectionService } from "../src/service.js";
import {
  acquireCollectionProfileLease,
  migrateCollectionConnections,
  releaseCollectionProfileLease,
  renewCollectionProfileLease,
} from "../src/collection-connections.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("collection connections", () => {
  test("persists an independently verified profile for each source platform", async () => {
    const openedProfiles: string[] = [];
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async ({ profileDirectory }) => {
        openedProfiles.push(profileDirectory);
        return { close: vi.fn() } as unknown as BrowserContext;
      }),
    };
    const adapters = createAdapters({ "1688": "connected" });
    const { baseUrl, dataDir } = await startService({ boundary, adapters });

    const response = await request(baseUrl, "/v1/collection-connections/1688", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      platform: "1688",
      status: "connected",
      lastVerifiedAt: expect.any(String),
    });
    expect(openedProfiles).toEqual([join(dataDir, "profiles", "1688")]);

    const listResponse = await request(baseUrl, "/v1/collection-connections");
    expect(await listResponse.json()).toEqual({
      items: [
        expect.objectContaining({ platform: "1688", status: "connected" }),
        expect.objectContaining({ platform: "shein", status: "not_connected" }),
        expect.objectContaining({ platform: "aliexpress", status: "not_connected" }),
      ],
    });
  });

  test("marks a profile as needing login without treating the page as connected", async () => {
    const boundary = createBoundary();
    const adapters = createAdapters({ shein: "needs_login" });
    const { baseUrl } = await startService({ boundary, adapters });

    const response = await request(baseUrl, "/v1/collection-connections/shein", {
      method: "POST",
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "collection_connection_needs_login",
      retryable: true,
    });
    const listResponse = await request(baseUrl, "/v1/collection-connections");
    expect(await listResponse.json()).toEqual({
      items: expect.arrayContaining([
        expect.objectContaining({ platform: "shein", status: "needs_login" }),
      ]),
    });
  });

  test("returns a stable conflict while the same profile lease is occupied", async () => {
    let release!: () => void;
    const verification = new Promise<"connected">((resolve) => {
      release = () => resolve("connected");
    });
    const boundary = createBoundary();
    const adapters = createAdapters({ "1688": verification });
    const { baseUrl } = await startService({ boundary, adapters });

    const first = request(baseUrl, "/v1/collection-connections/1688", {
      method: "POST",
    });
    await vi.waitFor(() => {
      expect(boundary.openPersistentContext).toHaveBeenCalledOnce();
    });

    const conflict = await request(
      baseUrl,
      "/v1/collection-connections/1688",
      { method: "POST" },
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "profile_in_use" });

    release();
    expect((await first).status).toBe(200);
  });

  test("renews a live profile lease so a second process cannot take it after the original expiry", () => {
    const database = new DatabaseSync(":memory:");
    migrateCollectionConnections(database);
    const owner = acquireCollectionProfileLease(
      database,
      "1688",
      new Date("2026-08-20T00:00:00.000Z"),
    );
    expect(owner).toEqual(expect.any(String));
    expect(renewCollectionProfileLease(
      database,
      "1688",
      owner!,
      new Date("2026-08-20T00:10:00.000Z"),
    )).toBe(true);
    expect(acquireCollectionProfileLease(
      database,
      "1688",
      new Date("2026-08-20T00:16:00.000Z"),
    )).toBeUndefined();

    releaseCollectionProfileLease(database, "1688", owner!);
    expect(acquireCollectionProfileLease(
      database,
      "1688",
      new Date("2026-08-20T00:16:00.000Z"),
    )).toEqual(expect.any(String));
    database.close();
  });
});

function createBoundary(): BrowserSessionBoundary {
  return {
    openPersistentContext: vi.fn(async () => {
      return { close: vi.fn() } as unknown as BrowserContext;
    }),
  };
}

function createAdapters(
  results: Partial<
    Record<SourcePlatform, "connected" | "needs_login" | Promise<"connected">>
  >,
): Record<SourcePlatform, CollectionSourceAdapter> {
  const createAdapter = (platform: SourcePlatform): CollectionSourceAdapter => ({
    platform,
    connect: vi.fn(async () => await (results[platform] ?? "connected")),
    captureProduct: vi.fn(),
    discoverProducts: vi.fn(),
  });
  return {
    "1688": createAdapter("1688"),
    shein: createAdapter("shein"),
    aliexpress: createAdapter("aliexpress"),
  };
}

async function startService({
  boundary,
  adapters,
}: {
  boundary: BrowserSessionBoundary;
  adapters: Record<SourcePlatform, CollectionSourceAdapter>;
}) {
  const dataDir = await mkdtemp(join(tmpdir(), "collection-connections-test-"));
  const service = createCollectionService({
    dataDir,
    token: "collection-secret",
    browserSessions: boundary,
    adapters,
  });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      await close(service.server);
      service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return { baseUrl, dataDir };
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: "Bearer collection-secret",
      ...init?.headers,
    },
  });
}
