import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createAsyncLocalService,
  createAsyncLocalWorker,
  openAsyncServiceDatabase,
  resolveRemoteHttpDbConfig,
} from "../src/index.js";

const definition = {
  serviceName: "http-rpc-test-service",
  apiTitle: "HTTP DB RPC Test Service",
};

describe("service-runtime HTTP DB RPC transport", () => {
  const token = "rpc-test-bearer-token";
  const internalToken = "rpc-test-internal-token";
  let dataDir = "";
  let baseUrl = "";
  let service: Awaited<ReturnType<typeof createAsyncLocalService>> | undefined;

  const prevEnable = process.env.ENABLE_INTERNAL_DB_RPC;
  const prevInternal = process.env.INTERNAL_API_TOKEN;
  const prevRemoteUrl = process.env.HTTP_RPC_TEST_SERVICE_REMOTE_DB_URL;
  const prevRemoteToken = process.env.HTTP_RPC_TEST_SERVICE_TOKEN;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "service-runtime-rpc-"));
    process.env.ENABLE_INTERNAL_DB_RPC = "true";
    process.env.INTERNAL_API_TOKEN = internalToken;

    service = await createAsyncLocalService(definition, { dataDir, token }, {
      migrateDatabase: async (db) => {
        await db.exec(`
          CREATE TABLE IF NOT EXISTS rpc_items (
            id TEXT PRIMARY KEY,
            label TEXT NOT NULL,
            payload BYTEA,
            created_at TIMESTAMPTZ NOT NULL
          )
        `);
      },
    });
    await new Promise<void>((resolve) => {
      service!.server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = service.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    process.env.HTTP_RPC_TEST_SERVICE_REMOTE_DB_URL = baseUrl;
    process.env.HTTP_RPC_TEST_SERVICE_TOKEN = token;
  });

  afterAll(async () => {
    if (prevEnable === undefined) delete process.env.ENABLE_INTERNAL_DB_RPC;
    else process.env.ENABLE_INTERNAL_DB_RPC = prevEnable;

    if (prevInternal === undefined) delete process.env.INTERNAL_API_TOKEN;
    else process.env.INTERNAL_API_TOKEN = prevInternal;

    if (prevRemoteUrl === undefined) delete process.env.HTTP_RPC_TEST_SERVICE_REMOTE_DB_URL;
    else process.env.HTTP_RPC_TEST_SERVICE_REMOTE_DB_URL = prevRemoteUrl;

    if (prevRemoteToken === undefined) delete process.env.HTTP_RPC_TEST_SERVICE_TOKEN;
    else process.env.HTTP_RPC_TEST_SERVICE_TOKEN = prevRemoteToken;

    delete process.env.WORKER_ID;

    await new Promise<void>((resolve) => service?.server.close(() => resolve()));
    await service?.close();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  test("resolves remote DB config and round-trips query, queryOne, execute, exec, Buffer and Date", async () => {
    const config = resolveRemoteHttpDbConfig(definition, process.env);
    expect(config).toBeDefined();
    expect(config?.rpcUrl).toBe(`${baseUrl}/v1/internal/db/rpc`);

    const remoteDb = await openAsyncServiceDatabase(definition, { dataDir });
    const binarySample = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]);
    const dateSample = new Date("2026-12-23T14:00:00.123Z");

    await remoteDb.execute(
      `INSERT INTO rpc_items (id, label, payload, created_at) VALUES ($1, $2, $3, $4)`,
      ["item-1", "alpha", binarySample, dateSample],
    );

    const one = await remoteDb.queryOne<{
      id: string;
      label: string;
      payload: Buffer;
      createdAt: Date;
    }>(
      `SELECT id, label, payload, created_at AS "createdAt" FROM rpc_items WHERE id = $1`,
      ["item-1"],
    );
    expect(one).toBeDefined();
    expect(one?.id).toBe("item-1");
    expect(one?.label).toBe("alpha");
    expect(Buffer.isBuffer(one?.payload)).toBe(true);
    expect(one?.payload.equals(binarySample)).toBe(true);
    expect(one?.createdAt instanceof Date).toBe(true);
    expect(one?.createdAt.toISOString()).toBe(dateSample.toISOString());

    const missing = await remoteDb.queryOne("SELECT id FROM rpc_items WHERE id = $1", ["nope"]);
    expect(missing).toBeUndefined();

    const rows = await remoteDb.query<{ id: string }>("SELECT id FROM rpc_items ORDER BY id");
    expect(rows).toEqual([{ id: "item-1" }]);

    await remoteDb.close();
  });

  test("supports transaction commit, rollback, and PostgreSQL error code propagation", async () => {
    const remoteDb = await openAsyncServiceDatabase(definition, { dataDir });
    const now = new Date("2026-12-23T15:00:00.000Z");

    await remoteDb.transaction(async (tx) => {
      await tx.execute(
        "INSERT INTO rpc_items (id, label, payload, created_at) VALUES ($1, $2, $3, $4)",
        ["tx-commit-1", "committed", null, now],
      );
      const inside = await tx.queryOne<{ id: string }>(
        "SELECT id FROM rpc_items WHERE id = $1",
        ["tx-commit-1"],
      );
      expect(inside?.id).toBe("tx-commit-1");
    });

    const committed = await remoteDb.queryOne<{ label: string }>(
      "SELECT label FROM rpc_items WHERE id = $1",
      ["tx-commit-1"],
    );
    expect(committed?.label).toBe("committed");

    let caughtError: (Error & { code?: string }) | undefined;
    try {
      await remoteDb.transaction(async (tx) => {
        await tx.execute(
          "INSERT INTO rpc_items (id, label, payload, created_at) VALUES ($1, $2, $3, $4)",
          ["tx-rollback-1", "should-rollback", null, now],
        );
        // Trigger PG unique constraint violation (23505)
        await tx.execute(
          "INSERT INTO rpc_items (id, label, payload, created_at) VALUES ($1, $2, $3, $4)",
          ["tx-commit-1", "duplicate", null, now],
        );
      });
    } catch (err) {
      caughtError = err as Error & { code?: string };
    }

    expect(caughtError).toBeDefined();
    expect(caughtError?.code).toBe("23505");

    const rolledBack = await remoteDb.queryOne(
      "SELECT id FROM rpc_items WHERE id = $1",
      ["tx-rollback-1"],
    );
    expect(rolledBack).toBeUndefined();
    await remoteDb.close();
  });

  test("worker heartbeats work via remote HTTP DB without pg connection", async () => {
    process.env.WORKER_ID = "remote-http-worker-01";
    const worker = await createAsyncLocalWorker(definition, { dataDir });
    try {
      const healthRes = await fetch(`${baseUrl}/v1/control-plane/health`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(healthRes.status).toBe(200);
      const health = await healthRes.json() as {
        workers: Array<{ workerId: string; online: boolean }>;
      };
      expect(health.workers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ workerId: "remote-http-worker-01", online: true }),
        ]),
      );
    } finally {
      await worker.close();
    }
  });

  test("rejects missing bearer token, missing internal token, or disabled RPC endpoint", async () => {
    const noBearer = await fetch(`${baseUrl}/v1/internal/db/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-token": internalToken,
      },
      body: JSON.stringify({ op: "query", sql: "SELECT 1" }),
    });
    expect(noBearer.status).toBe(401);

    const wrongInternal = await fetch(`${baseUrl}/v1/internal/db/rpc`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-internal-token": "wrong-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ op: "query", sql: "SELECT 1" }),
    });
    expect(wrongInternal.status).toBe(401);

    const disabledDataDir = mkdtempSync(join(tmpdir(), "service-runtime-rpc-off-"));
    const savedEnable = process.env.ENABLE_INTERNAL_DB_RPC;
    delete process.env.ENABLE_INTERNAL_DB_RPC;
    const disabledService = await createAsyncLocalService(definition, {
      dataDir: disabledDataDir,
      token,
    });
    try {
      await new Promise<void>((resolve) => {
        disabledService.server.listen(0, "127.0.0.1", () => resolve());
      });
      const addr = disabledService.server.address() as AddressInfo;
      const disabledRes = await fetch(`http://127.0.0.1:${addr.port}/v1/internal/db/rpc`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "x-internal-token": internalToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ op: "query", sql: "SELECT 1" }),
      });
      expect(disabledRes.status).toBe(404);
    } finally {
      process.env.ENABLE_INTERNAL_DB_RPC = savedEnable;
      await new Promise<void>((resolve) => disabledService.server.close(() => resolve()));
      await disabledService.close();
      rmSync(disabledDataDir, { recursive: true, force: true });
    }
  });
});
