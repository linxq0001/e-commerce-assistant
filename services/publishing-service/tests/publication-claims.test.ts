import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AsyncServiceDatabase, openAsyncServiceDatabase } from "@commerce/service-runtime";
import { afterEach, describe, expect, test } from "vitest";
import { publishingServiceDefinition } from "../src/definition.js";
import { migrateTargetStores } from "../src/target-store.js";
import { migratePublishingWorkflow } from "../src/publishing-migrations.js";
import {
  claimDuePublications,
  getPublicationAttempt,
  migratePublicationLifecycle,
  publicationConcurrency,
  recoverInterruptedPublications,
} from "../src/publication-lifecycle.js";

const databases: AsyncServiceDatabase[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.close()));
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

describe("publication claim scheduling", () => {
  test("keeps concurrency at two until the dual-store checklist is signed off", () => {
    const previous = process.env.PUBLICATION_CONCURRENCY;
    process.env.PUBLICATION_CONCURRENCY = "4";
    try {
      expect(publicationConcurrency()).toBe(2);
    } finally {
      if (previous === undefined) delete process.env.PUBLICATION_CONCURRENCY;
      else process.env.PUBLICATION_CONCURRENCY = previous;
    }
  });

  test("claims at most two distinct stores per cycle", async () => {
    const database = await openDatabase();
    for (const store of ["store-a", "store-b", "store-c"]) await seedStore(database, store);
    await seedAttempt(database, { attemptId: "a", storeId: "store-a", createdAt: "2026-09-14T00:00:01.000Z" });
    await seedAttempt(database, { attemptId: "b", storeId: "store-b", createdAt: "2026-09-14T00:00:02.000Z" });
    await seedAttempt(database, { attemptId: "c", storeId: "store-c", createdAt: "2026-09-14T00:00:03.000Z" });

    const claimed = await claimDuePublications(database, "worker-1", at("00:00:10"));
    expect(claimed.map((item) => item.attemptId)).toEqual(["a", "b"]);
    expect(await getPublicationAttempt(database, "c")).toMatchObject({ status: "queued", executionState: null });

    const next = await claimDuePublications(database, "worker-1", at("00:00:20"));
    expect(next).toEqual([]);
  });

  test("claims OpenAPI-bound stores up to PUBLICATION_OPENAPI_CONCURRENCY while keeping browser stores at two", async () => {
    const previous = process.env.PUBLICATION_OPENAPI_CONCURRENCY;
    process.env.PUBLICATION_OPENAPI_CONCURRENCY = "4";
    try {
      const database = await openDatabase();
      for (const store of ["s1", "s2", "s3", "s4", "s5"]) await seedStore(database, store);
      for (const [index, store] of ["s1", "s2", "s3", "s4", "s5"].entries()) {
        await seedAttempt(database, { attemptId: `att-${store}`, storeId: store, createdAt: `2026-09-14T00:00:0${index + 1}.000Z` });
      }
      await database.execute(
        "UPDATE publication_attempts SET binding_external_store_id = 'openapi' WHERE attempt_id IN ('att-s1', 'att-s2', 'att-s3', 'att-s4', 'att-s5')",
      );

      const claimed = await claimDuePublications(database, "worker-1", at("00:00:10"));
      expect(claimed.map((item) => item.attemptId)).toEqual(["att-s1", "att-s2", "att-s3", "att-s4"]);
      expect(await getPublicationAttempt(database, "att-s5")).toMatchObject({ status: "queued", executionState: null });
    } finally {
      if (previous === undefined) delete process.env.PUBLICATION_OPENAPI_CONCURRENCY;
      else process.env.PUBLICATION_OPENAPI_CONCURRENCY = previous;
    }
  });

  test("claims only the earliest attempt for a store and shows the rest as waiting for the lane", async () => {
    const database = await openDatabase();
    await seedStore(database, "store-a");
    await seedDraft(database, { storeId: "store-a", key: "a1" });
    await seedDraft(database, { storeId: "store-a", key: "a2" });
    await seedAttempt(database, {
      attemptId: "first", storeId: "store-a", key: "a1", createdAt: "2026-09-14T00:00:01.000Z",
    });
    await seedAttempt(database, {
      attemptId: "second", storeId: "store-a", key: "a2", createdAt: "2026-09-14T00:00:02.000Z",
    });

    const claimed = await claimDuePublications(database, "worker-1", at("00:00:10"));
    expect(claimed.map((item) => item.attemptId)).toEqual(["first"]);
    // 第二条尝试的业务状态保持 queued，只是对外显示在等这条店铺通道。
    expect(await getPublicationAttempt(database, "second")).toMatchObject({
      status: "queued",
      executionState: "waiting_for_store_lane",
    });
  });

  test("lets a stored claim be taken over once it is stale", async () => {
    const database = await openDatabase();
    await seedStore(database, "store-a");
    await seedAttempt(database, {
      attemptId: "a", storeId: "store-a", createdAt: "2026-09-14T00:00:01.000Z",
      lockedBy: "dead-worker", lockedAt: "2026-09-14T00:00:02.000Z",
      heartbeatAt: "2026-09-14T00:00:02.000Z",
    });

    // 心跳仍然新鲜时不能被别人抢走：另一个存活的 worker 正在做这件事。
    expect(await claimDuePublications(database, "worker-2", at("00:01:00"))).toEqual([]);
    // 心跳超出租约以后才可以被接管。
    expect(await claimDuePublications(database, "worker-2", at("00:10:00")))
      .toEqual([{ attemptId: "a", storeId: "store-a" }]);
    expect(await getPublicationAttempt(database, "a")).toMatchObject({ lockedBy: "worker-2" });
  });

  test("only one of two racing claimers can own an attempt", async () => {
    const database = await openDatabase();
    await seedStore(database, "store-a");
    await seedAttempt(database, { attemptId: "a", storeId: "store-a", createdAt: "2026-09-14T00:00:01.000Z" });

    const first = await claimDuePublications(database, "worker-1", at("00:00:10"), 2);
    const second = await claimDuePublications(database, "worker-2", at("00:00:10"), 2);
    expect(first.map((item) => item.attemptId)).toEqual(["a"]);
    expect(second).toEqual([]);
  });

  test("counts live claim capacity by distinct store", async () => {
    const database = await openDatabase();
    await seedStore(database, "store-a");
    await seedDraft(database, { storeId: "store-a", key: "a2" });
    await seedAttempt(database, {
      attemptId: "a1", storeId: "store-a", key: "store-a",
      createdAt: "2026-09-14T00:00:01.000Z",
      lockedBy: "worker-1", lockedAt: "2026-09-14T00:00:05.000Z",
      heartbeatAt: "2026-09-14T00:00:05.000Z",
    });
    await seedAttempt(database, {
      attemptId: "a2", storeId: "store-a", key: "a2",
      createdAt: "2026-09-14T00:00:02.000Z",
      lockedBy: "worker-1", lockedAt: "2026-09-14T00:00:05.000Z",
      heartbeatAt: "2026-09-14T00:00:05.000Z",
    });
    await seedStore(database, "store-b");
    await seedAttempt(database, {
      attemptId: "b", storeId: "store-b", createdAt: "2026-09-14T00:00:03.000Z",
    });

    expect(await claimDuePublications(database, "worker-2", at("00:00:10"), 2))
      .toEqual([{ attemptId: "b", storeId: "store-b" }]);
  });

  test("makes a later same-store attempt eligible once the earlier claim is released", async () => {
    const database = await openDatabase();
    await seedStore(database, "store-a");
    await seedDraft(database, { storeId: "store-a", key: "a1" });
    await seedDraft(database, { storeId: "store-a", key: "a2" });
    await seedAttempt(database, {
      attemptId: "first", storeId: "store-a", key: "a1", createdAt: "2026-09-14T00:00:01.000Z",
    });
    await seedAttempt(database, {
      attemptId: "second", storeId: "store-a", key: "a2", createdAt: "2026-09-14T00:00:02.000Z",
    });
    await claimDuePublications(database, "worker-1", at("00:00:10"));

    // 第一条尝试进入等待连接（不可执行的等待状态）后，第二条应当可以推进。
    await database.execute(`
      UPDATE publication_attempts SET status = 'awaiting_connection',
        locked_by = NULL, locked_at = NULL, heartbeat_at = NULL WHERE attempt_id = 'first'
    `);
    expect(await claimDuePublications(database, "worker-1", at("00:00:20")))
      .toEqual([{ attemptId: "second", storeId: "store-a" }]);
  });

  test("backs off a deferred attempt until nextAttemptAt is due", async () => {
    const database = await openDatabase();
    await seedStore(database, "store-a");
    await seedAttempt(database, {
      attemptId: "a", storeId: "store-a", createdAt: "2026-09-14T00:00:01.000Z",
      nextAttemptAt: "2026-09-14T00:00:30.000Z",
      executionState: "waiting_for_upload_dialog",
    });

    expect(await claimDuePublications(database, "worker-1", at("00:00:20"))).toEqual([]);
    expect(await getPublicationAttempt(database, "a")).toMatchObject({
      executionState: "waiting_for_upload_dialog",
    });
    expect(await claimDuePublications(database, "worker-1", at("00:00:31")))
      .toEqual([{ attemptId: "a", storeId: "store-a" }]);
  });

  test("requeues a stale pre-submit claim but keeps a fresh one", async () => {
    const database = await openDatabase();
    await seedStore(database, "store-a");
    await seedAttempt(database, {
      attemptId: "fresh", storeId: "store-a", createdAt: "2026-09-14T00:00:01.000Z",
      lockedBy: "worker-1", lockedAt: "2026-09-14T00:09:00.000Z",
      heartbeatAt: "2026-09-14T00:09:30.000Z",
    });
    await seedStore(database, "store-b");
    await seedAttempt(database, {
      attemptId: "stale", storeId: "store-b", createdAt: "2026-09-14T00:00:02.000Z",
      status: "filling", currentStep: "browser_form",
      lockedBy: "dead-worker", lockedAt: "2026-09-14T00:00:02.000Z",
      heartbeatAt: "2026-09-14T00:00:02.000Z",
    });

    await recoverInterruptedPublications(database, at("00:10:00"));
    expect(await getPublicationAttempt(database, "fresh")).toMatchObject({ status: "queued", lockedBy: "worker-1" });
    expect(await getPublicationAttempt(database, "stale")).toMatchObject({
      status: "queued", lockedBy: null, nextAttemptAt: null,
    });
    // 只有被回收的那条可以被领取；新鲜 claim 的店铺仍然被占用。
    expect(await claimDuePublications(database, "worker-2", at("00:10:00")))
      .toEqual([{ attemptId: "stale", storeId: "store-b" }]);
  });

  test("recovers only a stale in-flight submission and preserves its diagnostic reason", async () => {
    const database = await openDatabase();
    await seedStore(database, "store-a");
    await seedAttempt(database, {
      attemptId: "submitting", storeId: "store-a", createdAt: "2026-09-14T00:00:01.000Z",
      status: "submitting", currentStep: "automatic_submission",
      lockedBy: "dead-worker", lockedAt: "2026-09-14T00:00:02.000Z",
      heartbeatAt: "2026-09-14T00:00:02.000Z",
    });
    await seedStore(database, "store-b");
    await seedAttempt(database, {
      attemptId: "fresh-submitting", storeId: "store-b", createdAt: "2026-09-14T00:00:02.000Z",
      status: "submitting", currentStep: "automatic_submission",
      lockedBy: "live-worker", lockedAt: "2026-09-14T00:09:00.000Z",
      heartbeatAt: "2026-09-14T00:09:30.000Z",
    });

    await recoverInterruptedPublications(database, at("00:10:00"));
    expect(await getPublicationAttempt(database, "submitting")).toMatchObject({
      status: "result_unknown",
      lockedBy: null,
      platformReason: "The worker stopped while the platform submission was in flight.",
    });
    expect(await getPublicationAttempt(database, "fresh-submitting")).toMatchObject({
      status: "submitting",
      lockedBy: "live-worker",
      platformReason: null,
    });
    expect(await claimDuePublications(database, "worker-2", at("00:10:00"))).toEqual([]);
  });

  test("requeues a stale automatic-submission claim when submission never started", async () => {
    const database = await openDatabase();
    await seedStore(database, "store-a");
    await seedAttempt(database, {
      attemptId: "claimed-submit", storeId: "store-a", createdAt: "2026-09-14T00:00:01.000Z",
      status: "queued", currentStep: "automatic_submission",
      lockedBy: "dead-worker", lockedAt: "2026-09-14T00:00:02.000Z",
      heartbeatAt: "2026-09-14T00:00:02.000Z",
    });

    await recoverInterruptedPublications(database, at("00:10:00"));
    expect(await getPublicationAttempt(database, "claimed-submit")).toMatchObject({
      status: "queued",
      currentStep: "automatic_submission",
      lockedBy: null,
      platformReason: null,
    });
    expect(await claimDuePublications(database, "worker-2", at("00:10:00")))
      .toEqual([{ attemptId: "claimed-submit", storeId: "store-a" }]);
  });

  test("skips paused earlier same-store attempts when checking the store lane", async () => {
    const database = await openDatabase();
    await seedStore(database, "store-a");
    await seedDraft(database, { storeId: "store-a", key: "a1" });
    await seedDraft(database, { storeId: "store-a", key: "a2" });
    await seedAttempt(database, {
      attemptId: "paused-first",
      storeId: "store-a",
      key: "a1",
      createdAt: "2026-09-14T00:00:01.000Z",
      controlState: "paused",
    });
    await seedAttempt(database, {
      attemptId: "second",
      storeId: "store-a",
      key: "a2",
      createdAt: "2026-09-14T00:00:02.000Z",
    });

    expect(await getPublicationAttempt(database, "second")).toMatchObject({
      status: "queued",
      executionState: null,
    });
    const claimed = await claimDuePublications(database, "worker-1", at("00:00:10"));
    expect(claimed.map((item) => item.attemptId)).toEqual(["second"]);
  });

  test("skips soft-removed earlier same-store attempts when checking the store lane", async () => {
    const database = await openDatabase();
    await seedStore(database, "store-a");
    await seedDraft(database, { storeId: "store-a", key: "a1" });
    await seedDraft(database, { storeId: "store-a", key: "a2" });
    await seedAttempt(database, {
      attemptId: "removed-first",
      storeId: "store-a",
      key: "a1",
      createdAt: "2026-09-14T00:00:01.000Z",
      historyRemovedAt: "2026-09-14T00:00:05.000Z",
    });
    await seedAttempt(database, {
      attemptId: "second",
      storeId: "store-a",
      key: "a2",
      createdAt: "2026-09-14T00:00:02.000Z",
    });

    expect(await getPublicationAttempt(database, "second")).toMatchObject({
      status: "queued",
      executionState: null,
    });
    const claimed = await claimDuePublications(database, "worker-1", at("00:00:10"));
    expect(claimed.map((item) => item.attemptId)).toEqual(["second"]);
  });
});

function at(time: string): Date {
  return new Date(`2026-09-14T${time}.000Z`);
}

async function openDatabase(): Promise<AsyncServiceDatabase> {
  const dataDir = await mkdtemp(join(tmpdir(), "publication-claims-"));
  directories.push(dataDir);
  const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir }, async (opened) => {
    await migrateTargetStores(opened);
    await migratePublishingWorkflow(opened);
    await migratePublicationLifecycle(opened);
  });
  databases.push(database);
  return database;
}

/** 发布尝试的外键要求完整的店铺 → 投放任务 → 草稿 → 修订链。 */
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
  await seedDraft(database, { storeId, key: storeId });
}

/** 同一店铺的第二条尝试必须引用另一份草稿修订，所以需要单独造一条草稿链。 */
async function seedDraft(database: AsyncServiceDatabase, input: { storeId: string; key: string }): Promise<void> {
  const now = "2026-09-14T00:00:00.000Z";
  await database.execute(`
    INSERT INTO placement_tasks (task_id, source_product_id, store_id, category_id, status, created_at)
    VALUES ($1, $2, $3, 'necklaces', 'drafting', $4)
  `, [`task-${input.key}`, `product-${input.key}`, input.storeId, now]);
  await database.execute(`
    INSERT INTO publishing_drafts (draft_id, task_id, status, current_revision_id, created_at)
    VALUES ($1, $2, 'ready', $3, $4)
  `, [`draft-${input.key}`, `task-${input.key}`, `revision-${input.key}`, now]);
  await database.execute(`
    INSERT INTO draft_revisions (
      revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at
    ) VALUES ($1, $2, 1, $3, 'content-hash', '{"title":{"value":"Classic necklace"},"skus":[]}', $4)
  `, [`revision-${input.key}`, `draft-${input.key}`, `rule-${input.storeId}`, now]);
}

async function seedAttempt(database: AsyncServiceDatabase, input: {
  attemptId: string;
  storeId: string;
  key?: string;
  createdAt: string;
  status?: string;
  currentStep?: string | null;
  lockedBy?: string | null;
  lockedAt?: string | null;
  heartbeatAt?: string | null;
  nextAttemptAt?: string | null;
  executionState?: string | null;
  controlState?: string | null;
  historyRemovedAt?: string | null;
}): Promise<void> {
  const key = input.key ?? input.storeId;
  await database.execute(`
    INSERT INTO publication_attempts (
      attempt_id, draft_id, revision_id, store_id, idempotency_key, request_hash,
      submission_mode, status, created_at, current_step, execution_state,
      control_state, history_removed_at,
      locked_by, locked_at, heartbeat_at, next_attempt_at
    ) VALUES ($1, $2, $3, $4, $5, 'request-hash', 'manual', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
  `, [
    input.attemptId,
    `draft-${key}`,
    `revision-${key}`,
    input.storeId,
    `idempotency-${input.attemptId}`,
    input.status ?? "queued",
    input.createdAt,
    input.currentStep ?? null,
    input.executionState ?? null,
    input.controlState ?? null,
    input.historyRemovedAt ?? null,
    input.lockedBy ?? null,
    input.lockedAt ?? null,
    input.heartbeatAt ?? null,
    input.nextAttemptAt ?? null,
  ]);
}
