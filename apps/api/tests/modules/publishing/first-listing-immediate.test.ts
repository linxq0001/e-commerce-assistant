import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FirstListingObservation } from "@commerce/contracts";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { listingSchedule } from "../../../src/modules/publishing/first-listing-schedule.js";
import {
  batchListFirstListingAttempts,
  enrollFirstListing,
  getFirstListingStoreSettings,
  nextFirstListingStep,
  scanFirstListingStore,
  updateFirstListingStoreSettings,
  type FirstListingBrowser,
  type FirstListingPlan,
} from "../../../src/modules/publishing/first-listing-workflow.js";
import { parseImmediateListingByStore } from "../../../src/modules/publishing/platform-draft-publication.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

const samplePlan: FirstListingPlan = {
  quoteCents: 1000,
  padResourceIds: [],
  skus: [{ storeSku: "SKU-1", color: "Black", size: 37, priceCents: 1200 }],
} as unknown as FirstListingPlan;

function baseObservation(overrides: Partial<FirstListingObservation> = {}): FirstListingObservation {
  return {
    spu: "SPU-001",
    quoteStatus: "accepted",
    quoteCents: 1200,
    pendingListing: true,
    canRecolor: false,
    recolorVerified: true,
    pricesVerified: true,
    inventoryVerified: false,
    automaticShelf: true,
    canList: true,
    listed: false,
    ...overrides,
  };
}

describe("first-listing immediateListing & batch-list", () => {
  test("nextFirstListingStep pauses at stock when immediateListing is false", () => {
    expect(nextFirstListingStep("stock", samplePlan, baseObservation(), false, false)).toEqual({
      stage: "stock",
    });
    expect(nextFirstListingStep("stock", samplePlan, baseObservation({ listed: true }), false, false)).toEqual({
      stage: "listed",
    });
    expect(nextFirstListingStep("stock", samplePlan, baseObservation(), true, false)).toEqual({
      stage: "stock",
      action: "stock",
    });
    expect(nextFirstListingStep("stock", samplePlan, baseObservation(), false, true)).toEqual({
      stage: "stock",
      action: "stock",
    });
  });

  test("listingSchedule shows manual stock-and-list nextStep for stock hold", () => {
    const schedule = listingSchedule(
      {
        enteredAt: "2026-12-27T00:00:00.000Z",
        listingEnabled: 1,
        controlState: "active",
        manualRequired: 1,
        immediateListing: 0,
      },
      "stock",
      null,
    );
    expect(schedule.nextStep).toBe("运营确认写库存并上架");
  });

  test("parseImmediateListingByStore validates boolean map", () => {
    expect(parseImmediateListingByStore({})).toBeUndefined();
    expect(parseImmediateListingByStore({ immediateListingByStore: { s1: true, s2: false } })).toEqual({
      s1: true,
      s2: false,
    });
    expect(() => parseImmediateListingByStore({ immediateListingByStore: "bad" })).toThrow();
    expect(() => parseImmediateListingByStore({ immediateListingByStore: { s1: "yes" } })).toThrow();
  });
});

describe("first-listing immediateListing DB & route integration", () => {
  let rootDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
  const now = new Date("2026-12-27T02:00:00.000Z");

  beforeAll(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "eca-first-listing-imm-"));
    dbHandle = await createIsolatedTestDatabase("eca_first_listing_imm_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (rootDir) await rm(rootDir, { recursive: true, force: true });
  });

  async function seedAttempt(
    database: ReturnType<typeof createSchemaDatabase>,
    ids: { storeId: string; attemptId: string; productCode: string; spu: string },
    immediateListing: boolean,
  ) {
    const draftId = `draft-${ids.attemptId}`;
    const revisionId = `rev-${ids.attemptId}`;
    const taskId = `task-${ids.attemptId}`;
    const ruleVersionId = `rule-${ids.attemptId}`;
    await database.execute(
      `INSERT INTO platform_rule_versions (rule_version_id, store_id, category_id, parser_version, content_hash, rules_json, fetched_at)
       VALUES ($1, $2, 'cat-1', 'shein-openapi-1', $3, '{}', $4)
       ON CONFLICT (rule_version_id) DO NOTHING`,
      [ruleVersionId, ids.storeId, `rule-hash-${ids.attemptId}`, now.toISOString()],
    );
    await database.execute(
      `INSERT INTO placement_tasks (task_id, source_product_id, store_id, category_id, rule_version_id, status, created_at)
       VALUES ($1, $2, $3, 'cat-1', $4, 'confirmed', $5)
       ON CONFLICT (task_id) DO NOTHING`,
      [taskId, `src-${ids.attemptId}`, ids.storeId, ruleVersionId, now.toISOString()],
    );
    await database.execute(
      `INSERT INTO publishing_drafts (draft_id, task_id, current_revision_id, status, created_at)
       VALUES ($1, $2, $3, 'ready', $4)
       ON CONFLICT (draft_id) DO NOTHING`,
      [draftId, taskId, revisionId, now.toISOString()],
    );
    await database.execute(
      `INSERT INTO draft_revisions (revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at)
       VALUES ($1, $2, 1, $3, 'hash-1', '{}', $4)
       ON CONFLICT (revision_id) DO NOTHING`,
      [revisionId, draftId, ruleVersionId, now.toISOString()],
    );
    await database.execute(
      `INSERT INTO publication_attempts (
         attempt_id, draft_id, revision_id, store_id, idempotency_key, request_hash,
         submission_mode, status, product_code, platform_product_id, binding_external_store_id,
         binding_target_id, created_at, submitted_at
       ) VALUES ($1, $2, $3, $4, $5, 'req-hash', 'automatic', 'published', $6, $7, 'openapi', 'openapi:ok-1', $8, $8)`,
      [ids.attemptId, draftId, revisionId, ids.storeId, `idem-${ids.attemptId}`, ids.productCode, ids.spu, now.toISOString()],
    );
    await enrollFirstListing(database, ids.attemptId, ids.storeId, samplePlan, immediateListing);
    await database.execute(
      `UPDATE first_listing_runs SET stage = 'stock', spu = $1 WHERE attempt_id = $2`,
      [ids.spu, ids.attemptId],
    );
  }

  test("store default setting does not mutate existing runs, scan pauses at stock, and batch-list unlocks & completes", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir: join(rootDir, "media"),
      publishingDataDir: join(rootDir, "pub"),
      now: () => now,
    });
    const pubDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");

    // Ensure migrations have run by listing stores
    const listRes = await app.request("/api/publishing/target-stores");
    expect(listRes.status).toBe(200);

    const createStoreRes = await app.request("/api/publishing/target-stores", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "fl-imm-store-1",
      },
      body: JSON.stringify({
        name: "Immediate Test Store",
        platform: "shein-us-marketplace",
        platformStoreId: "shein-imm-001",
      }),
    });
    expect(createStoreRes.status).toBe(201);
    const { storeId } = (await createStoreRes.json()) as { storeId: string };
    await pubDb.execute(`UPDATE target_stores SET connection_status = 'connected' WHERE store_id = $1`, [storeId]);

    // Enable first listing with immediateListing: false
    const putRes = await app.request(`/api/publishing/stores/${storeId}/first-listing`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, immediateListing: false }),
    });
    expect(putRes.status).toBe(200);
    expect(await putRes.json()).toEqual({ enabled: true, immediateListing: false });

    const getRes = await app.request(`/api/publishing/stores/${storeId}/first-listing`);
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({ enabled: true, immediateListing: false });

    await seedAttempt(pubDb, { storeId, attemptId: "att-hold-1", productCode: "PC-1", spu: "SPU-1" }, false);
    await seedAttempt(pubDb, { storeId, attemptId: "att-hold-2", productCode: "PC-2", spu: "SPU-2" }, false);

    // Changing store default back to true must NOT affect existing runs
    const updated = await updateFirstListingStoreSettings(pubDb, storeId, { immediateListing: true }, now);
    expect(updated).toEqual({ enabled: true, immediateListing: true });
    expect(await getFirstListingStoreSettings(pubDb, storeId)).toEqual({ enabled: true, immediateListing: true });

    const runBefore = await pubDb.queryOne<{ immediate: number }>(
      `SELECT immediate_listing AS immediate FROM first_listing_runs WHERE attempt_id = 'att-hold-1'`,
    );
    expect(runBefore?.immediate).toBe(0);

    // Auto scan stops at stock without calling applyFirstListing
    const appliedActions: string[] = [];
    const stocked = new Set<string>();
    const listed = new Set<string>();
    const browser: FirstListingBrowser = {
      now: () => now,
      observeFirstListing: vi.fn(async (_storeId, target) =>
        baseObservation({
          spu: target.spu ?? (target.productCode === "PC-1" ? "SPU-1" : "SPU-2"),
          inventoryVerified: stocked.has(target.productCode),
          listed: listed.has(target.productCode),
        }),
      ),
      applyFirstListing: vi.fn(async (_storeId, target, action) => {
        appliedActions.push(`${target.productCode}:${action}`);
        if (action === "stock") stocked.add(target.productCode);
        if (action === "list") listed.add(target.productCode);
        return "submitted" as const;
      }),
    };

    await scanFirstListingStore(pubDb, browser, storeId, now, { scheduled: true });
    expect(appliedActions).toEqual([]);

    const held = await pubDb.queryOne<{
      stage: string;
      canList: number;
      manualRequired: number;
      nextCheckAt: string | null;
      immediateListing: number;
    }>(
      `SELECT stage, can_list AS "canList", manual_required AS "manualRequired",
              next_check_at AS "nextCheckAt", immediate_listing AS "immediateListing"
       FROM first_listing_runs WHERE attempt_id = 'att-hold-1'`,
    );
    expect(held).toEqual({
      stage: "stock",
      canList: 1,
      manualRequired: 1,
      nextCheckAt: null,
      immediateListing: 0,
    });

    // Batch-list unlocks both and runs stock -> list sequentially for the same store
    const batchRes = await batchListFirstListingAttempts(
      pubDb,
      browser,
      ["att-hold-1", "att-hold-2", "att-missing"],
      now,
    );
    expect(batchRes.summary).toEqual({ succeeded: 2, failed: 1, total: 3 });
    expect(batchRes.items[0]).toEqual({ attemptId: "att-hold-1", ok: true });
    expect(batchRes.items[1]).toEqual({ attemptId: "att-hold-2", ok: true });
    expect(batchRes.items[2]).toMatchObject({ attemptId: "att-missing", ok: false, code: "not_found" });
    expect(appliedActions).toEqual(["PC-1:stock", "PC-1:list", "PC-2:stock", "PC-2:list"]);

    const after = await pubDb.queryOne<{ stage: string; immediateListing: number }>(
      `SELECT stage, immediate_listing AS "immediateListing" FROM first_listing_runs WHERE attempt_id = 'att-hold-1'`,
    );
    expect(after).toEqual({ stage: "listed", immediateListing: 1 });
  });
});
