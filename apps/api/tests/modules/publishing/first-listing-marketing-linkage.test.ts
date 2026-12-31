import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { computeMigrationChecksum, runAllMigrations } from "../../../src/db/migrate.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { migratePublishing } from "../../../src/modules/publishing/publishing-migrations.js";
import {
  enrollFirstListing,
  mergeSkcNamesJson,
  recordFirstListingSkcNames,
  scanFirstListingStore,
  type FirstListingBrowser,
  type FirstListingListedEvent,
  type FirstListingPlan,
} from "../../../src/modules/publishing/first-listing-workflow.js";
import { readFirstListingQuote } from "../../../src/modules/publishing/selection-service-client.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

describe("first-listing marketing linkage", () => {
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    dbHandle = await createIsolatedTestDatabase("eca_fl_mkt_link");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
  });

  test("readFirstListingQuote snapshots discountRate and planName when present and stays backward compatible", async () => {
    const withRate = await readFirstListingQuote(
      {
        readFirstListingQuote: async () => ({
          selectionId: "sel-1",
          forwarderId: "fwd-1",
          planId: "plan-1",
          quoteCents: 4206,
          discountRate: 0.65,
          planName: "65% 折扣 · 10% 毛利",
        }),
        readSelectionPrefill: async () => undefined,
      },
      "draft-1",
      "src-1",
      "CODE-1",
    );
    expect(withRate).toEqual({
      selectionId: "sel-1",
      forwarderId: "fwd-1",
      planId: "plan-1",
      quoteCents: 4206,
      discountRate: 0.65,
      planName: "65% 折扣 · 10% 毛利",
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          page: { total: 1 },
          items: [
            {
              selectionId: "sel-2",
              decision: "selected",
              input: { category: "women_shoes", productCode: "CODE-2" },
              forwarder: { forwarderId: "fwd-2" },
              pricingPlans: [
                {
                  planId: "plan-2",
                  forwarderId: "fwd-2",
                  name: "75% 折扣 · 10% 毛利",
                  quoteUsd: 35.5,
                  discountRate: 0.75,
                  isCurrent: true,
                },
              ],
              publishing: {
                draftId: "draft-2",
                sourceProductId: "src-2",
                platform: "shein-us-marketplace",
              },
            },
          ],
        }),
        { status: 200 },
      ),
    ) as typeof fetch;
    try {
      const fromHttp = await readFirstListingQuote(
        { baseUrl: "https://selection.local", token: "tok" },
        "draft-2",
        "src-2",
        "CODE-2",
      );
      expect(fromHttp).toEqual({
        selectionId: "sel-2",
        forwarderId: "fwd-2",
        planId: "plan-2",
        quoteCents: 3550,
        discountRate: 0.75,
        planName: "75% 折扣 · 10% 毛利",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("mergeSkcNamesJson deduplicates and ignores malformed legacy JSON", () => {
    expect(mergeSkcNamesJson("not-json", ["skc-1", "skc-2", "skc-1"])).toBe(
      JSON.stringify(["skc-1", "skc-2"]),
    );
    expect(mergeSkcNamesJson(JSON.stringify(["skc-1"]), ["skc-2", "skc-1"])).toBe(
      JSON.stringify(["skc-1", "skc-2"]),
    );
    expect(mergeSkcNamesJson(null, [])).toBeNull();
  });

  test("persists skc_names and invokes read-only onListed hook exactly when transitioning into listed", async () => {
    const pubDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");
    const now = new Date("2026-12-31T02:00:00.000Z");

    await pubDb.execute(
      `
        INSERT INTO target_stores (store_id, name, platform, platform_store_id, submission_mode, connection_status, created_at)
        VALUES ('store-fl-1', '鞋01', 'shein-us-marketplace', 'GS1466983', 'automatic', 'connected', $1)
      `,
      [now.toISOString()],
    );
    await pubDb.execute(
      `INSERT INTO platform_rule_versions (rule_version_id, store_id, category_id, parser_version, content_hash, rules_json, fetched_at)
       VALUES ('rv-1', 'store-fl-1', 'cat-1', 'v1', 'hash-1', '{}', $1)`,
      [now.toISOString()],
    );
    await pubDb.execute(
      `INSERT INTO placement_tasks (task_id, source_product_id, store_id, category_id, rule_version_id, status, created_at)
       VALUES ('task-fl-1', 'src-fl-1', 'store-fl-1', 'cat-1', 'rv-1', 'ready', $1)`,
      [now.toISOString()],
    );
    await pubDb.execute(
      `INSERT INTO publishing_drafts (draft_id, task_id, status, current_revision_id, created_at)
       VALUES ('draft-fl-1', 'task-fl-1', 'ready', 'rev-fl-1', $1)`,
      [now.toISOString()],
    );
    await pubDb.execute(
      `INSERT INTO draft_revisions (revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at)
       VALUES ('rev-fl-1', 'draft-fl-1', 1, 'rv-1', 'ch-1', '{"skus":[]}', $1)`,
      [now.toISOString()],
    );
    await pubDb.execute(
      `
        INSERT INTO publication_attempts (
          attempt_id, draft_id, revision_id, store_id, idempotency_key, request_hash,
          submission_mode, status, platform_product_id, product_code, binding_external_store_id,
          binding_target_id, submitted_at, created_at
        ) VALUES (
          'att-fl-1', 'draft-fl-1', 'rev-fl-1', 'store-fl-1', 'idem-fl-1', 'rh-1',
          'automatic', 'published', 'x2612161107827316', '1048706637424', 'openapi',
          'openapi:ok1', $1, $1
        )
      `,
      [now.toISOString()],
    );
    await pubDb.execute(
      `INSERT INTO first_listing_stores (store_id, enabled, immediate_listing, next_scan_at)
       VALUES ('store-fl-1', 1, 1, $1)`,
      [now.toISOString()],
    );

    const plan: FirstListingPlan = {
      selectionId: "sel-fl-1",
      forwarderId: "fwd-1",
      planId: "plan-fl-1",
      quoteCents: 2875,
      discountRate: 0.65,
      planName: "65% 折扣 · 10% 毛利",
      padResourceIds: [],
      skus: [{ storeSku: "1048706637424-37", priceCents: 2875, inventory: 100, size: 37, color: "白色" }],
    };
    await enrollFirstListing(pubDb, "att-fl-1", "store-fl-1", plan, true);
    await pubDb.execute(
      `UPDATE first_listing_runs SET stage = 'ready_to_list', spu = 'x2612161107827316' WHERE attempt_id = 'att-fl-1'`,
    );

    await recordFirstListingSkcNames(pubDb, "att-fl-1", ["sx261216110782731605906"]);

    const listedEvents: FirstListingListedEvent[] = [];
    const browser: FirstListingBrowser = {
      now: () => now,
      onListed: async (event) => {
        listedEvents.push(event);
      },
      observeFirstListing: async () => ({
        spu: "x2612161107827316",
        pendingListing: false,
        canRecolor: false,
        recolorVerified: true,
        pricesVerified: true,
        inventoryVerified: true,
        automaticShelf: true,
        canList: false,
        listed: true,
        skcNames: ["sx261216110782731605906", "sx261216110782731649840"],
      }),
      applyFirstListing: async () => "not_applied",
    };

    await scanFirstListingStore(pubDb, browser, "store-fl-1", now, { scheduled: true });

    const runRow = await pubDb.queryOne<{ stage: string; skcNames: string; planJson: string }>(
      `SELECT stage, skc_names AS "skcNames", plan_json AS "planJson" FROM first_listing_runs WHERE attempt_id = 'att-fl-1'`,
    );
    expect(runRow?.stage).toBe("listed");
    expect(JSON.parse(runRow!.skcNames)).toEqual([
      "sx261216110782731605906",
      "sx261216110782731649840",
    ]);
    expect(JSON.parse(runRow!.planJson)).toMatchObject({
      discountRate: 0.65,
      planName: "65% 折扣 · 10% 毛利",
    });
    expect(listedEvents).toHaveLength(1);
    expect(listedEvents[0]).toMatchObject({
      storeId: "store-fl-1",
      attemptId: "att-fl-1",
      spu: "x2612161107827316",
      skcNames: ["sx261216110782731605906", "sx261216110782731649840"],
    });
  });

  test("P0-1: runAllMigrations re-runs publishing migration when old wrapper-only checksum is seeded", async () => {
    const legacyChecksum = computeMigrationChecksum("publishing", [migratePublishing]);
    await dbHandle.ctx.pool.query(
      `ALTER TABLE "publishing"."first_listing_runs" DROP COLUMN IF EXISTS "skc_names"`,
    );
    await dbHandle.ctx.pool.query(
      `
        INSERT INTO "platform"."schema_migrations" ("domain", "checksum", "applied_at")
        VALUES ('publishing', $1, now())
        ON CONFLICT ("domain") DO UPDATE SET "checksum" = excluded."checksum"
      `,
      [legacyChecksum],
    );

    await runAllMigrations(dbHandle.ctx.pool);

    const colCheck = await dbHandle.ctx.pool.query(
      `
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'publishing'
          AND table_name = 'first_listing_runs'
          AND column_name = 'skc_names'
      `,
    );
    expect(colCheck.rowCount).toBe(1);

    const checksumRow = await dbHandle.ctx.pool.query<{ checksum: string }>(
      `SELECT "checksum" FROM "platform"."schema_migrations" WHERE "domain" = 'publishing'`,
    );
    expect(checksumRow.rows[0]?.checksum).not.toBe(legacyChecksum);
  });
});
