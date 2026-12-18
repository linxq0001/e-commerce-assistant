import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type AsyncServiceDatabase, openAsyncServiceDatabase } from "@commerce/service-runtime";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Client } from "pg";
import { publishingServiceDefinition } from "../src/definition.js";
import { migrateTargetStores } from "../src/target-store.js";
import { migratePublishingWorkflow } from "../src/publishing-migrations.js";
import { migratePublicationLifecycle } from "../src/publication-lifecycle.js";

const connectionString = process.env.PUBLISHING_POSTGRES_TEST_URL;
const runFile = promisify(execFile);
const schema = `publication_claim_${randomUUID().replaceAll("-", "")}`;
let admin: Client | undefined;
let database: AsyncServiceDatabase | undefined;
let scopedUrl = "";

describe.skipIf(!connectionString)("PostgreSQL publication claim contract", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
    const url = new URL(connectionString!);
    url.searchParams.set("options", `-csearch_path=${schema}`);
    scopedUrl = url.toString();
    database = await openAsyncServiceDatabase(
      publishingServiceDefinition,
      { dataDir: ".", databaseUrl: scopedUrl },
      async (opened) => {
        await migrateTargetStores(opened);
        await migratePublishingWorkflow(opened);
        await migratePublicationLifecycle(opened);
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

  test("two independent processes cannot claim more than two distinct stores", async () => {
    for (const storeId of ["store-a", "store-b", "store-c", "store-d"]) {
      await seedStore(database!, storeId);
      await seedAttempt(database!, storeId);
    }
    const helper = fileURLToPath(new URL("./support/run-postgres-claim.mts", import.meta.url));
    const now = "2026-09-14T00:00:10.000Z";
    const results = await Promise.all(["worker-a", "worker-b"].map(async (owner) => {
      const { stdout } = await runFile("npx", ["tsx", helper, scopedUrl, owner, now]);
      const payloadLine = stdout.trim().split("\n").at(-1) ?? "";
      return JSON.parse(payloadLine) as Array<{ attemptId: string; storeId: string }>;
    }));

    const claimed = results.flat();
    expect(new Set(claimed.map((item) => item.storeId)).size).toBeLessThanOrEqual(2);
    expect(new Set(claimed.map((item) => item.attemptId)).size).toBe(claimed.length);
    const live = await database!.queryOne<{ count: number | string }>(`
      SELECT COUNT(DISTINCT store_id) AS count FROM publication_attempts
      WHERE locked_by IS NOT NULL
    `);
    expect(Number(live?.count)).toBeLessThanOrEqual(2);
  }, 30_000);

  test("one draft revision keeps a single live attempt even after a removal or a cancellation", async () => {
    await seedStore(database!, "store-e");
    await seedAttempt(database!, "store-e");
    const insertAttempt = (attemptId: string, key: string) => database!.execute(`
      INSERT INTO publication_attempts (
        attempt_id, draft_id, revision_id, store_id, idempotency_key,
        request_hash, submission_mode, status, created_at
      ) VALUES ($1, 'draft-store-e', 'revision-store-e', 'store-e', $2, 'hash', 'manual', 'queued', $3)
    `, [attemptId, key, "2026-09-14T00:00:02.000Z"]);

    // 同一个草稿修订默认只有一条有效尝试，并发确认不能造出第二条。
    await expect(insertAttempt("attempt-store-e-2", "key-store-e-2")).rejects.toThrow();

    await database!.execute(
      "UPDATE publication_attempts SET history_removed_at = $1 WHERE attempt_id = 'attempt-store-e'",
      ["2026-09-14T00:01:00.000Z"],
    );
    await expect(insertAttempt("attempt-store-e-2", "key-store-e-2")).resolves.toBeDefined();

    // 结束（取消）同样解除身份占用，但两条记录都留在库里可审计。
    await database!.execute("UPDATE publication_attempts SET status = 'cancelled' WHERE attempt_id = 'attempt-store-e-2'");
    await expect(insertAttempt("attempt-store-e-3", "key-store-e-3")).resolves.toBeDefined();
    const total = await database!.queryOne<{ count: number | string }>(`
      SELECT COUNT(*) AS count FROM publication_attempts
      WHERE draft_id = 'draft-store-e' AND revision_id = 'revision-store-e'
    `);
    expect(Number(total?.count)).toBe(3);
  });
});

async function seedStore(database: AsyncServiceDatabase, storeId: string): Promise<void> {
  const now = "2026-09-14T00:00:00.000Z";
  await database.execute(`
    INSERT INTO target_stores (store_id, name, platform, platform_store_id, connection_status, created_at)
    VALUES ($1, $2, 'aliexpress-global', $3, 'connected', $4)
  `, [storeId, storeId, `platform-${storeId}`, now]);
  await database.execute(`
    INSERT INTO platform_rule_versions (
      rule_version_id, store_id, category_id, parser_version, content_hash, rules_json, fetched_at
    ) VALUES ($1, $2, 'necklaces', 'fixture-1', 'hash', '{}', $3)
  `, [`rule-${storeId}`, storeId, now]);
  await database.execute(`
    INSERT INTO placement_tasks (task_id, source_product_id, store_id, category_id, status, created_at)
    VALUES ($1, $2, $3, 'necklaces', 'drafting', $4)
  `, [`task-${storeId}`, `product-${storeId}`, storeId, now]);
  await database.execute(`
    INSERT INTO publishing_drafts (draft_id, task_id, status, current_revision_id, created_at)
    VALUES ($1, $2, 'ready', $3, $4)
  `, [`draft-${storeId}`, `task-${storeId}`, `revision-${storeId}`, now]);
  await database.execute(`
    INSERT INTO draft_revisions (
      revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at
    ) VALUES ($1, $2, 1, $3, 'content-hash', '{"title":{"value":"Product"},"skus":[]}', $4)
  `, [`revision-${storeId}`, `draft-${storeId}`, `rule-${storeId}`, now]);
}

async function seedAttempt(database: AsyncServiceDatabase, storeId: string): Promise<void> {
  await database.execute(`
    INSERT INTO publication_attempts (
      attempt_id, draft_id, revision_id, store_id, idempotency_key,
      request_hash, submission_mode, status, created_at
    ) VALUES ($1, $2, $3, $4, $5, 'hash', 'manual', 'queued', $6)
  `, [
    `attempt-${storeId}`,
    `draft-${storeId}`,
    `revision-${storeId}`,
    storeId,
    `key-${storeId}`,
    "2026-09-14T00:00:01.000Z",
  ]);
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
