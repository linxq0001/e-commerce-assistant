import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Client } from "pg";
import { openServiceDatabase } from "@commerce/service-runtime";
import { storeServiceDefinition } from "../src/definition.js";
import { migrateStores } from "../src/stores.js";
import {
  applyStoreConnectionCheck,
  cancelStoreConnectionRecovery,
  dueStoreConnectionRecoveries,
  getStoreConnectionRecovery,
  migrateStoreRecoveries,
  startStoreConnectionRecovery,
} from "../src/store-recovery.js";

const connectionString = process.env.STORE_POSTGRES_TEST_URL;
const schema = `store_recovery_pg_${randomUUID().replaceAll("-", "")}`;
let admin: Client | undefined;
let database: DatabaseSync | undefined;

describe.skipIf(!connectionString)("PostgreSQL store connection recovery state", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
    const url = new URL(connectionString!);
    url.searchParams.set("options", `-csearch_path=${schema}`);
    database = openServiceDatabase(
      storeServiceDefinition,
      { dataDir: ".", databaseUrl: url.toString() },
      (opened) => {
        migrateStores(opened);
        migrateStoreRecoveries(opened);
      },
    );
  }, 30_000);

  afterAll(async () => {
    database?.close();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)} CASCADE`);
      await admin.end();
    }
  });

  test("keeps one active recovery per store, backs off, and cascades on delete", () => {
    const now = new Date("2026-09-17T00:00:00.000Z");
    seedStore(database!, "store-pg");
    const started = startStoreConnectionRecovery(database!, "store-pg", now);
    expect(started.recovery.status).toBe("waiting_login");
    expect(dueStoreConnectionRecoveries(database!, now, 5)).toHaveLength(1);

    // 重复发起复用同一条记录，唯一索引不会冲突。
    const again = startStoreConnectionRecovery(database!, "store-pg", now);
    expect(again.reused).toBe(true);
    expect(again.recovery.recoveryId).toBe(started.recovery.recoveryId);

    applyStoreConnectionCheck(
      database!, started.recovery.recoveryId,
      { status: "waiting_login", detailCode: "store_connection_needs_login" },
      now, { baseMs: 3_000, maxMs: 15_000 },
    );
    const checked = getStoreConnectionRecovery(database!, "store-pg")!;
    expect(checked.nextCheckAt).toBe(new Date(now.getTime() + 3_000).toISOString());
    expect(checked.attempts).toBe(1);
    // 退避未到期时不会被再次调度。
    expect(dueStoreConnectionRecoveries(database!, now, 5)).toHaveLength(0);
    expect(dueStoreConnectionRecoveries(database!, new Date(now.getTime() + 3_000), 5)).toHaveLength(1);

    expect(cancelStoreConnectionRecovery(database!, "store-pg", now)?.status).toBe("cancelled");
    expect(dueStoreConnectionRecoveries(database!, new Date(now.getTime() + 600_000), 5)).toHaveLength(0);

    // 店铺被删除时恢复记录随店铺级联删除，旧窗口不会认成新店铺。
    database!.prepare("DELETE FROM stores WHERE store_id = ?").run("store-pg");
    expect(database!.prepare(
      "SELECT COUNT(*) AS count FROM store_connection_recoveries",
    ).get()).toMatchObject({ count: "0" });
  }, 30_000);
});

function seedStore(database: DatabaseSync, storeId: string): void {
  database.prepare(`
    INSERT INTO stores (store_id, name, platform, platform_store_id, created_at)
    VALUES (?, '女鞋', 'shein-us-marketplace', ?, ?)
  `).run(storeId, `GS-${storeId}`, "2026-09-17T00:00:00.000Z");
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
