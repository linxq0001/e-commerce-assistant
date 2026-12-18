import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PoolClient } from "pg";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createAsyncLocalService,
  openAsyncServiceDatabase,
  sendJson,
  type AsyncServiceDatabase,
} from "../src/index.js";
import { wrapPostgresMigrationDatabase } from "../src/async-database.js";
import { close, listen } from "../../../tests/support/http-service.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

describe("async service database runtime", () => {
  test("requires a PostgreSQL connection string when test env is absent", async () => {
    const previous = process.env.COMMERCE_TEST_POSTGRES_URL;
    delete process.env.COMMERCE_TEST_POSTGRES_URL;
    try {
      await expect(
        openAsyncServiceDatabase(
          { serviceName: "missing-url-test", apiTitle: "Missing URL" },
          { dataDir: join(tmpdir(), "missing-url-test") },
        ),
      ).rejects.toThrow("Missing PostgreSQL connection string");
    } finally {
      if (previous !== undefined) process.env.COMMERCE_TEST_POSTGRES_URL = previous;
    }
  });

  test("commits and rolls back transactions cleanly on PostgreSQL", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "pg-tx-test-"));
    const database = await openAsyncServiceDatabase(
      { serviceName: "pg-tx-test", apiTitle: "PG TX Test" },
      { dataDir },
    );
    cleanups.push(async () => {
      await database.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    await database.exec("CREATE TABLE items (id TEXT PRIMARY KEY, count INTEGER NOT NULL)");
    await database.transaction(async (tx) => {
      await tx.execute("INSERT INTO items (id, count) VALUES ($1, $2)", ["a", 1]);
    });

    await expect(
      database.transaction(async (tx) => {
        await tx.execute("INSERT INTO items (id, count) VALUES ($1, $2)", ["b", 2]);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");

    const rows = await database.query<{ id: string; count: number }>(
      "SELECT id, count FROM items ORDER BY id",
    );
    expect(rows).toEqual([{ id: "a", count: 1 }]);
  });

  test("serves async HTTP handlers and health checks without blocking", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "async-service-test-"));
    const service = await createAsyncLocalService(
      { serviceName: "async-runtime", apiTitle: "Async Runtime API" },
      { dataDir, token: "async-secret" },
      {
        async migrateDatabase(database) {
          await database.exec("CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, label TEXT NOT NULL)");
          await database.execute(
            "INSERT INTO records (id, label) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
            ["r-1", "ready"],
          );
        },
        async handleRequest(request, response, database) {
          if (request.method === "GET" && request.url === "/v1/records") {
            const rows = await database.query("SELECT id, label FROM records");
            sendJson(response, 200, { items: rows });
            return true;
          }
          return false;
        },
      },
    );
    const baseUrl = await listen(service.server);
    cleanups.push(async () => {
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const health = await fetch(`${baseUrl}/v1/health`, {
      headers: { authorization: "Bearer async-secret" },
    });
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      service: "async-runtime",
      status: "available",
      database: "ready",
    });

    const records = await fetch(`${baseUrl}/v1/records`, {
      headers: { authorization: "Bearer async-secret" },
    });
    expect(records.status).toBe(200);
    expect(await records.json()).toEqual({ items: [{ id: "r-1", label: "ready" }] });
  });

  test("routes saved migration database references to poolDb after migration finishes", async () => {
    let migrating = true;
    const clientQuery = vi.fn(async () => ({ rows: [{ source: "client" }], rowCount: 1 }));
    const poolQuery = vi.fn(async () => [{ source: "pool" }]);
    const poolExecute = vi.fn(async () => ({ rowCount: 1 }));
    const client = { query: clientQuery } as unknown as PoolClient;
    const poolDb: AsyncServiceDatabase = {
      dialect: "postgresql",
      query: poolQuery,
      queryOne: vi.fn(async () => ({ source: "pool" })),
      execute: poolExecute,
      exec: vi.fn(async () => undefined),
      transaction: vi.fn(async (fn) => fn(poolDb)),
      close: vi.fn(async () => undefined),
    };

    const migrationDb = wrapPostgresMigrationDatabase(client, poolDb, () => migrating);
    await expect(migrationDb.query("SELECT 1")).resolves.toEqual([{ source: "client" }]);
    migrating = false;
    await expect(migrationDb.query("SELECT 2")).resolves.toEqual([{ source: "pool" }]);
    await migrationDb.execute("UPDATE t SET x = 1");
    expect(clientQuery).toHaveBeenCalledTimes(1);
    expect(poolQuery).toHaveBeenCalledTimes(1);
    expect(poolExecute).toHaveBeenCalledTimes(1);
  });
});
