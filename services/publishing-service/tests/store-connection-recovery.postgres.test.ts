import { randomUUID } from "node:crypto";
import { type AsyncServiceDatabase, openAsyncServiceDatabase } from "@commerce/service-runtime";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Client } from "pg";
import { publishingServiceDefinition } from "../src/definition.js";
import { migrateTargetStores } from "../src/target-store.js";
import { migratePublishingWorkflow } from "../src/publishing-migrations.js";
import { migratePublicationLifecycle } from "../src/publication-lifecycle.js";
import { migratePublishingOperationLog } from "../src/publishing-operation-log.js";
import { recoverAwaitingConnectionPublications } from "../src/store-connection-recovery.js";
import type { StoreConnectionRecoveryBoundary } from "../src/store-service-client.js";

const connectionString = process.env.PUBLISHING_POSTGRES_TEST_URL;
const schema = `store_recovery_${randomUUID().replaceAll("-", "")}`;
let admin: Client | undefined;
let database: AsyncServiceDatabase | undefined;

describe.skipIf(!connectionString)("PostgreSQL store connection recovery", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
    const url = new URL(connectionString!);
    url.searchParams.set("options", `-csearch_path=${schema}`);
    database = await openAsyncServiceDatabase(
      publishingServiceDefinition,
      { dataDir: ".", databaseUrl: url.toString() },
      async (opened) => {
        await migrateTargetStores(opened);
        await migratePublishingWorkflow(opened);
        await migratePublicationLifecycle(opened);
        await migratePublishingOperationLog(opened);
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

  test("requeues active attempts atomically, keeps controls, and stays idempotent", async () => {
    const storeId = "store-recovery";
    await seedStore(database!, storeId);
    await seedAttempt(database!, storeId, "attempt-active-1", "queued", "active", "2026-09-14T00:00:01.000Z");
    await seedAttempt(database!, storeId, "attempt-active-2", "queued", "active", "2026-09-14T00:00:02.000Z");
    await seedAttempt(database!, storeId, "attempt-pause-requested", "awaiting_connection", "pause_requested", "2026-09-14T00:00:03.000Z");
    await seedAttempt(database!, storeId, "attempt-cancel-requested", "awaiting_connection", "cancel_requested", "2026-09-14T00:00:04.000Z");
    await seedAttempt(database!, storeId, "attempt-paused", "awaiting_connection", "paused", "2026-09-14T00:00:05.000Z");
    await seedAttempt(database!, storeId, "attempt-cancelled", "cancelled", "cancelled", "2026-09-14T00:00:06.000Z");
    await seedAttempt(database!, storeId, "attempt-published", "published", "active", "2026-09-14T00:00:07.000Z");
    // 已经在执行、并且带着新 claim 的尝试不能被恢复清掉 claim。
    await seedAttempt(database!, storeId, "attempt-running", "filling", "active", "2026-09-14T00:00:08.000Z");
    await database!.execute(`
      UPDATE publication_attempts SET status = 'awaiting_connection',
        current_step = 'basic_information', platform_reason = 'store_connection_required',
        execution_state = 'waiting_for_store_connection', next_attempt_at = '2026-09-14T00:00:09.000Z'
      WHERE attempt_id IN ('attempt-active-1', 'attempt-active-2')
    `);
    await database!.execute(`
      UPDATE publication_attempts SET locked_by = 'worker-live', locked_at = $1,
        heartbeat_at = $2, status = 'awaiting_connection'
      WHERE attempt_id = 'attempt-running'
    `, ["2026-09-14T00:00:10.000Z", "2026-09-14T00:00:10.000Z"]);

    const now = new Date("2026-09-14T00:01:00.000Z");
    expect(await recoverAwaitingConnectionPublications({
      database: database!, boundary: connectedBoundary(storeId), now,
    })).toBe(true);

    const rows = await database!.query(`
      SELECT attempt_id AS "attemptId", status, COALESCE(control_state, 'active') AS "controlState",
        current_step AS "currentStep", platform_reason AS "platformReason",
        execution_state AS "executionState", next_attempt_at AS "nextAttemptAt",
        locked_by AS "lockedBy"
      FROM publication_attempts ORDER BY created_at
    `);
    expect(rows).toMatchObject([
      { attemptId: "attempt-active-1", status: "queued", currentStep: "basic_information",
        platformReason: null, executionState: null, nextAttemptAt: null, lockedBy: null },
      { attemptId: "attempt-active-2", status: "queued", currentStep: "basic_information",
        platformReason: null, executionState: null, nextAttemptAt: null, lockedBy: null },
      // pause_requested / cancel_requested 先收敛成稳定状态，不再被恢复拉起。
      { attemptId: "attempt-pause-requested", status: "awaiting_connection", controlState: "paused" },
      { attemptId: "attempt-cancel-requested", status: "cancelled", controlState: "cancelled" },
      { attemptId: "attempt-paused", status: "awaiting_connection", controlState: "paused" },
      { attemptId: "attempt-cancelled", status: "cancelled", controlState: "cancelled" },
      { attemptId: "attempt-published", status: "published" },
      // 已经持有 claim 的工作不会被恢复抢走。
      { attemptId: "attempt-running", status: "awaiting_connection", lockedBy: "worker-live" },
    ]);
    expect(await recoveryOf(database!, storeId)).toMatchObject({ connectionStatus: "connected" });

    // 第二次恢复必须是空操作：已推进的新状态不能被清空。
    expect(await recoverAwaitingConnectionPublications({
      database: database!, boundary: connectedBoundary(storeId), now,
    })).toBe(false);
    expect(await database!.query(`
      SELECT attempt_id AS "attemptId", status, current_step AS "currentStep"
      FROM publication_attempts
      WHERE attempt_id IN ('attempt-active-1', 'attempt-active-2', 'attempt-running')
      ORDER BY attempt_id
    `)).toMatchObject([
      { attemptId: "attempt-active-1", status: "queued", currentStep: "basic_information" },
      { attemptId: "attempt-active-2", status: "queued", currentStep: "basic_information" },
      { attemptId: "attempt-running", status: "awaiting_connection", currentStep: null },
    ]);
    expect((await recoverAwaitingConnectionPublications({
      database: database!, boundary: connectedBoundary(storeId), now,
    }))).toBe(false);
  }, 30_000);
});

function connectedBoundary(storeId: string): StoreConnectionRecoveryBoundary {
  return {
    startConnectionRecovery: async () => {
      throw new Error("The recovery already exists.");
    },
    readConnectionRecovery: async (requestedStoreId) => requestedStoreId === storeId
      ? {
        connectionStatus: "connected",
        recovery: {
          recoveryId: "recovery-1",
          storeId,
          status: "connected" as const,
          detailCode: null,
          attempts: 1,
          lastCheckedAt: "2026-09-14T00:00:30.000Z",
          nextCheckAt: null,
          createdAt: "2026-09-14T00:00:00.000Z",
          updatedAt: "2026-09-14T00:00:30.000Z",
          endedAt: "2026-09-14T00:00:30.000Z",
        },
      }
      : undefined,
  };
}

async function recoveryOf(database: AsyncServiceDatabase, storeId: string) {
  return await database.queryOne<{ connectionStatus: string }>(
    "SELECT connection_status AS \"connectionStatus\" FROM target_stores WHERE store_id = $1",
    [storeId],
  );
}

async function seedStore(database: AsyncServiceDatabase, storeId: string): Promise<void> {
  const now = "2026-09-14T00:00:00.000Z";
  await database.execute(`
    INSERT INTO target_stores (store_id, name, platform, platform_store_id, connection_status, created_at)
    VALUES ($1, $2, 'shein-us-marketplace', $3, 'needs_login', $4)
  `, [storeId, storeId, `GS-${storeId}`, now]);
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

async function seedAttempt(
  database: AsyncServiceDatabase,
  storeId: string,
  attemptId: string,
  status: string,
  controlState: string,
  createdAt: string,
): Promise<void> {
  const now = "2026-09-14T00:00:00.000Z";
  await database.execute(`
    INSERT INTO placement_tasks (task_id, source_product_id, store_id, category_id, status, created_at)
    VALUES ($1, $2, $3, 'necklaces', 'drafting', $4)
  `, [`task-${attemptId}`, `product-${attemptId}`, storeId, now]);
  await database.execute(`
    INSERT INTO publishing_drafts (draft_id, task_id, status, current_revision_id, created_at)
    VALUES ($1, $2, 'ready', $3, $4)
  `, [`draft-${attemptId}`, `task-${attemptId}`, `revision-${attemptId}`, now]);
  await database.execute(`
    INSERT INTO draft_revisions (
      revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at
    ) VALUES ($1, $2, 1, $3, 'content-hash', '{"title":{"value":"Product"},"skus":[]}', $4)
  `, [`revision-${attemptId}`, `draft-${attemptId}`, `rule-${storeId}`, now]);
  await database.execute(`
    INSERT INTO publication_attempts (
      attempt_id, draft_id, revision_id, store_id, idempotency_key,
      request_hash, submission_mode, status, control_state, created_at
    ) VALUES ($1, $2, $3, $4, $5, 'hash', 'manual', $6, $7, $8)
  `, [attemptId, `draft-${attemptId}`, `revision-${attemptId}`, storeId, `key-${attemptId}`, status, controlState, createdAt]);
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
