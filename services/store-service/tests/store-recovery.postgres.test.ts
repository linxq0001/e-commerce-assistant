import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Client } from "pg";
import { openAsyncServiceDatabase, type AsyncServiceDatabase } from "@commerce/service-runtime";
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
let database: AsyncServiceDatabase | undefined;

describe.skipIf(!connectionString)("PostgreSQL store connection recovery state", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
    const url = new URL(connectionString!);
    url.searchParams.set("options", `-csearch_path=${schema}`);
    database = await openAsyncServiceDatabase(
      storeServiceDefinition,
      { dataDir: ".", databaseUrl: url.toString() },
      async (opened) => {
        await migrateStores(opened);
        await migrateStoreRecoveries(opened);
      },
    );
  }, 30_000);

  afterAll(async () => {
    await database?.close();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)} CASCADE`);
      await admin.end();
    }
  });

  test("keeps one active recovery per store, backs off, and cascades on delete", async () => {
    const now = new Date("2026-09-17T00:00:00.000Z");
    await seedStore(database!, "store-pg");
    const started = await startStoreConnectionRecovery(database!, "store-pg", now);
    expect(started.recovery.status).toBe("waiting_login");
    expect(await dueStoreConnectionRecoveries(database!, now, 5)).toHaveLength(1);

    // 重复发起复用同一条记录，唯一索引不会冲突。
    const again = await startStoreConnectionRecovery(database!, "store-pg", now);
    expect(again.reused).toBe(true);
    expect(again.recovery.recoveryId).toBe(started.recovery.recoveryId);

    await applyStoreConnectionCheck(
      database!, started.recovery.recoveryId,
      { status: "waiting_login", detailCode: "store_connection_needs_login" },
      now, { baseMs: 3_000, maxMs: 15_000 },
    );
    const checked = (await getStoreConnectionRecovery(database!, "store-pg"))!;
    expect(checked.nextCheckAt).toBe(new Date(now.getTime() + 3_000).toISOString());
    expect(checked.attempts).toBe(1);
    // 退避未到期时不会被再次调度。
    expect(await dueStoreConnectionRecoveries(database!, now, 5)).toHaveLength(0);
    expect(await dueStoreConnectionRecoveries(database!, new Date(now.getTime() + 3_000), 5)).toHaveLength(1);

    expect((await cancelStoreConnectionRecovery(database!, "store-pg", now))?.status).toBe("cancelled");
    expect(await dueStoreConnectionRecoveries(database!, new Date(now.getTime() + 600_000), 5)).toHaveLength(0);

    // 店铺被删除时恢复记录随店铺级联删除，旧窗口不会认成新店铺。
    await database!.execute("DELETE FROM stores WHERE store_id = $1", ["store-pg"]);
    expect(await database!.queryOne(
      "SELECT COUNT(*) AS count FROM store_connection_recoveries",
    )).toMatchObject({ count: "0" });
  }, 30_000);
});

async function seedStore(database: AsyncServiceDatabase, storeId: string): Promise<void> {
  await database.execute(
    `
      INSERT INTO stores (store_id, name, platform, platform_store_id, created_at)
      VALUES ($1, '女鞋', 'shein-us-marketplace', $2, $3)
    `,
    [storeId, `GS-${storeId}`, "2026-09-17T00:00:00.000Z"],
  );
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
