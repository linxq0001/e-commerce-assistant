import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase, type AsyncServiceDatabase } from "@commerce/service-runtime";
import type { BrowserContext } from "playwright-core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type {
  BrowserSessionBoundary,
  CollectionSourceAdapter,
  SourcePlatform,
} from "../src/browser-session.js";
import { createCollectionService } from "../src/service.js";
import { migrateCollectionStore } from "../src/collection-store.js";
import {
  acquireCollectionProfileLease,
  listCollectionConnections,
  migrateCollectionConnections,
  releaseCollectionProfileLease,
  recoverCollectionConnection,
  renewCollectionProfileLease,
  withCollectionProfile,
} from "../src/collection-connections.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("collection connections", () => {
  test("persists an independently verified profile for each source platform", async () => {
    const openedProfiles: string[] = [];
    const visibility: boolean[] = [];
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async ({ profileDirectory, visible }) => {
        openedProfiles.push(profileDirectory);
        visibility.push(visible);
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
    expect(visibility).toEqual([false]);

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
    expect(boundary.openPersistentContext).toHaveBeenCalledTimes(2);
    expect(boundary.openPersistentContext).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ visible: false }),
    );
    expect(boundary.openPersistentContext).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ visible: true }),
    );
  });

  test("opens a visible login window only after the background check needs it", async () => {
    const visibility: boolean[] = [];
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async ({ visible }) => {
        visibility.push(visible);
        return { close: vi.fn() } as unknown as BrowserContext;
      }),
    };
    const connect = vi.fn(async (_context: BrowserContext, options?: { waitForLogin?: boolean }) =>
      options?.waitForLogin ? "connected" : "needs_login",
    );
    const adapters = createAdapters();
    adapters["1688"].connect = connect;
    const { baseUrl } = await startService({ boundary, adapters });

    const response = await request(baseUrl, "/v1/collection-connections/1688", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(visibility).toEqual([false, true]);
    expect(connect).toHaveBeenNthCalledWith(1, expect.anything());
    expect(connect).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      { waitForLogin: true },
    );
  });

  test("reopens an interrupted background collection in a visible login window", async () => {
    const recoveryUrl = "https://shop.example.1688.com/page/offerlist.htm";
    const visibility: boolean[] = [];
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async ({ visible }) => {
        visibility.push(visible);
        return { close: vi.fn() } as unknown as BrowserContext;
      }),
    };
    const adapters = createAdapters();
    adapters["1688"].connect = vi.fn(async (_context, options) => {
      expect(options).toEqual({ waitForLogin: true, recoveryUrl });
      return "connected" as const;
    });
    const database = await openMemoryCollectionDatabase();
    await migrateCollectionConnections(database);
    await migrateCollectionStore(database);

    await expect(recoverCollectionConnection(database, "1688", {
      dataDir: "/tmp/collection",
      browserSessions: boundary,
      adapters,
      now: () => new Date("2026-08-21T00:00:00.000Z"),
    }, recoveryUrl)).resolves.toBe("connected");

    expect(visibility).toEqual([true]);
    expect(await listCollectionConnections(database)).toEqual(expect.arrayContaining([
      expect.objectContaining({ platform: "1688", status: "connected" }),
    ]));
    await database.close();
  });

  test("resumes every login-blocked item after the visible login succeeds", async () => {
    const boundary = createBoundary();
    const adapters = createAdapters({ "1688": "connected" });
    const database = await openMemoryCollectionDatabase();
    await migrateCollectionConnections(database);
    await migrateCollectionStore(database);
    await database.execute(
      `
        INSERT INTO collection_batches (
          batch_id, kind, status, idempotency_key, request_sha256, created_at, updated_at
        ) VALUES ('blocked-batch', 'details', 'needs_login', 'blocked-key', 'blocked-sha', $1, $2)
      `,
      ["2026-08-21T00:00:00.000Z", "2026-08-21T00:00:00.000Z"],
    );
    await database.execute(
      `
        INSERT INTO collection_items (
          item_id, batch_id, platform, submitted_url, canonical_url, status,
          error_code, error_detail, created_at, updated_at
        ) VALUES ('blocked-item', 'blocked-batch', '1688', 'https://detail.1688.com/offer/1.html',
          'https://detail.1688.com/offer/1.html', 'needs_login',
          'collection_connection_needs_login', 'Reconnect this source before retrying.', $1, $2)
      `,
      ["2026-08-21T00:00:00.000Z", "2026-08-21T00:00:00.000Z"],
    );

    await expect(recoverCollectionConnection(database, "1688", {
      dataDir: "/tmp/collection",
      browserSessions: boundary,
      adapters,
      now: () => new Date("2026-08-21T00:01:00.000Z"),
    })).resolves.toBe("connected");

    expect(await database.queryOne(`
      SELECT status, error_code AS "errorCode", error_detail AS "errorDetail"
      FROM collection_items WHERE item_id = 'blocked-item'
    `)).toEqual({ status: "queued", errorCode: null, errorDetail: null });
    await database.close();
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

  test("keeps the profile lease until the verified context closes", async () => {
    let finishClose!: () => void;
    const firstContextClosed = new Promise<void>((resolve) => {
      finishClose = resolve;
    });
    let openedContexts = 0;
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async () => {
        openedContexts += 1;
        return {
          close:
            openedContexts === 1
              ? vi.fn(async () => firstContextClosed)
              : vi.fn(),
        } as unknown as BrowserContext;
      }),
    };
    const { baseUrl } = await startService({
      boundary,
      adapters: createAdapters({ "1688": "connected" }),
    });

    const verified = await request(
      baseUrl,
      "/v1/collection-connections/1688",
      { method: "POST" },
    );
    expect(verified.status).toBe(200);

    const conflict = await request(
      baseUrl,
      "/v1/collection-connections/1688",
      { method: "POST" },
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "profile_in_use" });
    expect(boundary.openPersistentContext).toHaveBeenCalledOnce();

    finishClose();
  });

  test("renews a live profile lease so a second process cannot take it after the original expiry", async () => {
    const database = await openMemoryCollectionDatabase();
    await migrateCollectionConnections(database);
    const owner = await acquireCollectionProfileLease(
      database,
      "1688",
      new Date("2026-08-20T00:00:00.000Z"),
    );
    expect(owner).toEqual(expect.any(String));
    expect(await renewCollectionProfileLease(
      database,
      "1688",
      owner!,
      new Date("2026-08-20T00:10:00.000Z"),
    )).toBe(true);
    expect(await acquireCollectionProfileLease(
      database,
      "1688",
      new Date("2026-08-20T00:16:00.000Z"),
    )).toBeUndefined();

    await releaseCollectionProfileLease(database, "1688", owner!);
    expect(await acquireCollectionProfileLease(
      database,
      "1688",
      new Date("2026-08-20T00:16:00.000Z"),
    )).toEqual(expect.any(String));
    await database.close();
  });

  test("owns profile context cleanup and lease release around a caller operation", async () => {
    const database = await openMemoryCollectionDatabase();
    await migrateCollectionConnections(database);
    const close = vi.fn();
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(
        async () => ({ close }) as unknown as BrowserContext,
      ),
    };

    const result = await withCollectionProfile(
      database,
      "1688",
      {
        dataDir: "/tmp/collection",
        browserSessions: boundary,
        now: () => new Date("2026-08-21T00:00:00.000Z"),
      },
      false,
      async () => "captured",
    );

    expect(result).toMatchObject({
      acquired: true,
      opened: true,
      value: "captured",
    });
    expect(close).toHaveBeenCalledOnce();
    expect(
      await acquireCollectionProfileLease(
        database,
        "1688",
        new Date("2026-08-21T00:00:00.000Z"),
      ),
    ).toEqual(expect.any(String));
    await database.close();
  });

  test("releases the profile lease when context cleanup fails", async () => {
    const database = await openMemoryCollectionDatabase();
    await migrateCollectionConnections(database);
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(
        async () =>
          ({
            close: vi.fn(async () => {
              throw new Error("context close failed");
            }),
          }) as unknown as BrowserContext,
      ),
    };

    await expect(
      withCollectionProfile(
        database,
        "1688",
        {
          dataDir: "/tmp/collection",
          browserSessions: boundary,
          now: () => new Date("2026-08-21T00:00:00.000Z"),
        },
        false,
        async () => undefined,
      ),
    ).rejects.toThrow("context close failed");
    expect(
      await acquireCollectionProfileLease(
        database,
        "1688",
        new Date("2026-08-21T00:00:00.000Z"),
      ),
    ).toEqual(expect.any(String));
    await database.close();
  });

  test("renews the profile lease while the context is closing", async () => {
    vi.useFakeTimers();
    const database = await openMemoryCollectionDatabase();
    await migrateCollectionConnections(database);
    let now = new Date("2026-08-21T00:00:00.000Z");
    let finishClose!: () => void;
    let closeStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      closeStarted = resolve;
    });
    const closing = new Promise<void>((resolve) => {
      finishClose = resolve;
    });
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(
        async () =>
          ({
            close: vi.fn(async () => {
              closeStarted();
              await closing;
            }),
          }) as unknown as BrowserContext,
      ),
    };

    try {
      const profile = withCollectionProfile(
        database,
        "1688",
        { dataDir: "/tmp/collection", browserSessions: boundary, now: () => now },
        false,
        async () => undefined,
      );
      await started;
      now = new Date("2026-08-21T00:16:00.000Z");
      await vi.advanceTimersByTimeAsync(60_000);

      expect(
        await acquireCollectionProfileLease(database, "1688", now),
      ).toBeUndefined();

      finishClose();
      await profile;
    } finally {
      await database.close();
      vi.useRealTimers();
    }
  });

  test("closes the context when profile lease renewal fails", async () => {
    vi.useFakeTimers();
    const database = await openMemoryCollectionDatabase();
    await migrateCollectionConnections(database);
    let finishWork!: () => void;
    let workStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      workStarted = resolve;
    });
    const pendingWork = new Promise<void>((resolve) => {
      finishWork = resolve;
    });
    const closeContext = vi.fn();
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(
        async () => ({ close: closeContext }) as unknown as BrowserContext,
      ),
    };
    const profile = withCollectionProfile(
      database,
      "1688",
      {
        dataDir: "/tmp/collection",
        browserSessions: boundary,
        now: () => new Date("2026-08-21T00:00:00.000Z"),
      },
      false,
      async () => {
        workStarted();
        await pendingWork;
      },
    );

    try {
      await started;
      await database.execute(
        "UPDATE collection_connections SET lease_owner = 'other-worker' WHERE platform = '1688'",
      );
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.advanceTimersByTimeAsync(1_000);
      // Let the async PostgreSQL heartbeat query settle under fake timers.
      await vi.waitFor(() => {
        expect(closeContext).toHaveBeenCalled();
      });
    } finally {
      finishWork();
      await profile.catch(() => undefined);
      await database.close();
      vi.useRealTimers();
    }
  });

  test("releases the lease without opening a context when preparation has no work", async () => {
    const database = await openMemoryCollectionDatabase();
    await migrateCollectionConnections(database);
    const boundary = createBoundary();

    const result = await withCollectionProfile(
      database,
      "1688",
      {
        dataDir: "/tmp/collection",
        browserSessions: boundary,
        now: () => new Date("2026-08-21T00:00:00.000Z"),
      },
      false,
      async () => undefined,
      () => false,
    );

    expect(result).toEqual({ acquired: true, opened: false });
    expect(boundary.openPersistentContext).not.toHaveBeenCalled();
    expect(
      await acquireCollectionProfileLease(
        database,
        "1688",
        new Date("2026-08-21T00:00:00.000Z"),
      ),
    ).toEqual(expect.any(String));
    await database.close();
  });

  test("reclaims unexpired leases from dead local processes without preempting live or opaque owners", async () => {
    const database = await openMemoryCollectionDatabase();
    await migrateCollectionConnections(database);
    const now = new Date("2026-08-21T00:00:00.000Z");

    await database.execute(
      `
        UPDATE collection_connections
        SET lease_owner = 'pid:999999999:dead-owner', lease_expires_at = '2999-01-01T00:00:00.000Z'
        WHERE platform = '1688'
      `,
    );
    const reclaimedOwner = await acquireCollectionProfileLease(database, "1688", now);
    expect(reclaimedOwner).toMatch(new RegExp(`^pid:${process.pid}:`));

    await database.execute(
      `
        UPDATE collection_connections
        SET lease_owner = $1, lease_expires_at = '2999-01-01T00:00:00.000Z'
        WHERE platform = '1688'
      `,
      [`pid:${process.pid}:live-owner`],
    );
    expect(await acquireCollectionProfileLease(database, "1688", now)).toBeUndefined();

    await database.execute(
      `
        UPDATE collection_connections
        SET lease_owner = 'other-worker', lease_expires_at = '2999-01-01T00:00:00.000Z'
        WHERE platform = '1688'
      `,
    );
    expect(await acquireCollectionProfileLease(database, "1688", now)).toBeUndefined();
    await database.close();
  });

  test("retries post-handshake CloakBrowser session limit errors with a fresh browser context", async () => {
    const database = await openMemoryCollectionDatabase();
    await migrateCollectionConnections(database);
    const closedContexts: number[] = [];
    let opened = 0;
    const boundary: BrowserSessionBoundary = {
      openPersistentContext: vi.fn(async () => {
        const index = ++opened;
        return {
          close: vi.fn(async () => {
            closedContexts.push(index);
          }),
        } as unknown as BrowserContext;
      }),
    };

    let workCalls = 0;
    const result = await withCollectionProfile(
      database,
      "shein",
      {
        dataDir: "/tmp/collection",
        browserSessions: boundary,
        now: () => new Date("2026-08-21T00:00:00.000Z"),
        sessionLimitRetryDelaysMs: [10, 10],
      },
      false,
      async () => {
        workCalls += 1;
        if (workCalls < 3) {
          throw new Error(
            "CloakBrowser Pro: session limit reached for your plan. Close another running session or upgrade your plan.",
          );
        }
        return "ok";
      },
    );

    expect(result).toEqual({ acquired: true, opened: true, value: "ok" });
    expect(workCalls).toBe(3);
    expect(boundary.openPersistentContext).toHaveBeenCalledTimes(3);
    expect(closedContexts).toEqual([1, 2, 3]);
    await database.close();
  });
});

let memoryDbSeq = 0;

async function openMemoryCollectionDatabase(): Promise<AsyncServiceDatabase> {
  memoryDbSeq += 1;
  return openAsyncServiceDatabase(
    { serviceName: "collection-connections-test", apiTitle: "Connections Test" },
    { dataDir: `/tmp/collection-connections-mem-${memoryDbSeq}` },
  );
}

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
  > = {},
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
  const service = await createCollectionService({
    dataDir,
    token: "collection-secret",
    browserSessions: boundary,
    adapters,
  });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      await close(service.server);
      await service.close();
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
