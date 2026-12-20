import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { describe, expect, test, vi } from "vitest";
import { publishingServiceDefinition } from "../src/definition.js";
import { nextFirstListingCheckAt } from "../src/first-listing-schedule.js";
import {
  enrollFirstListing,
  migrateFirstListing,
  scanFirstListingStore,
  setFirstListingEnabled,
  type FirstListingBrowser,
} from "../src/first-listing-workflow.js";
import { migratePublicationLifecycle } from "../src/publication-lifecycle.js";
import { migratePublishingOperationLog } from "../src/publishing-operation-log.js";
import { migratePublishingWorkflow } from "../src/publishing-migrations.js";
import { migrateTargetStores } from "../src/target-store.js";

describe("first-listing tiered backoff and store batch aggregation", () => {
  test("applies tiered backoff for awaiting_quote (30s -> 2m -> 5m) and keeps 15m for later stages", () => {
    const t0 = new Date("2026-12-19T10:00:00.000Z");
    expect(nextFirstListingCheckAt("awaiting_quote", t0.toISOString(), new Date(t0.getTime() + 30_000))).toBe(
      new Date(t0.getTime() + 60_000).toISOString(),
    );
    expect(nextFirstListingCheckAt("awaiting_quote", t0.toISOString(), new Date(t0.getTime() + 3 * 60_000))).toBe(
      new Date(t0.getTime() + 5 * 60_000).toISOString(),
    );
    expect(nextFirstListingCheckAt("awaiting_quote", t0.toISOString(), new Date(t0.getTime() + 12 * 60_000))).toBe(
      new Date(t0.getTime() + 17 * 60_000).toISOString(),
    );
    expect(nextFirstListingCheckAt("checking_recolor", t0.toISOString(), new Date(t0.getTime() + 30_000))).toBe(
      new Date(t0.getTime() + 30_000 + 15 * 60_000).toISOString(),
    );
  });

  test("aggregates all awaiting_quote SPUs in a store into one reviewBatch per store scan", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fl-batch-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: dir }, async (db) => {
      await migrateTargetStores(db);
      await migratePublishingWorkflow(db);
      await migratePublicationLifecycle(db);
      await migratePublishingOperationLog(db);
      await migrateFirstListing(db);
    });
    try {
      const now = new Date("2026-12-19T10:00:00.000Z");
      await database.execute(
        "INSERT INTO target_stores (store_id, name, platform, platform_store_id, connection_status, submission_mode, created_at) VALUES ('shop', '店铺1', 'shein-us-marketplace', 'GS1', 'connected', 'automatic', $1)",
        [now.toISOString()],
      );
      await setFirstListingEnabled(database, "shop", true, now);
      await database.execute(
        "INSERT INTO platform_rule_versions (rule_version_id, store_id, category_id, parser_version, content_hash, rules_json, fetched_at) VALUES ('rv', 'shop', 'cat', 'v1', 'h1', '{}', $1)",
        [now.toISOString()],
      );
      for (const idx of [1, 2, 3]) {
        await database.execute("INSERT INTO placement_tasks (task_id, source_product_id, store_id, category_id, status, created_at) VALUES ($1, $2, 'shop', 'cat', 'ready', $3)", [`task-${idx}`, `src-${idx}`, now.toISOString()]);
        await database.execute("INSERT INTO publishing_drafts (draft_id, task_id, status, created_at) VALUES ($1, $2, 'ready', $3)", [`draft-${idx}`, `task-${idx}`, now.toISOString()]);
        await database.execute("INSERT INTO draft_revisions (revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at) VALUES ($1, $2, 1, 'rv', $1, '{}', $3)", [`rev-${idx}`, `draft-${idx}`, now.toISOString()]);
        await database.execute("UPDATE publishing_drafts SET current_revision_id = $1 WHERE draft_id = $2", [`rev-${idx}`, `draft-${idx}`]);
        await database.execute(
          `INSERT INTO publication_attempts (attempt_id, draft_id, revision_id, store_id, idempotency_key, request_hash, submission_mode, status, product_code, platform_product_id, binding_external_store_id, binding_target_id, submitted_at, created_at)
           VALUES ($1, $2, $3, 'shop', $1, $1, 'automatic', 'platform_processing', $4, $5, 'openapi', 'openapi:k1', $6, $6)`,
          [`att-${idx}`, `draft-${idx}`, `rev-${idx}`, `CODE-${idx}`, `SPU-${idx}`, now.toISOString()],
        );
        await enrollFirstListing(database, `att-${idx}`, "shop", {
          selectionId: `sel-${idx}`,
          forwarderId: "fwd-1",
          planId: "plan-1",
          quoteCents: 2500,
          padResourceIds: [],
          skus: [{ storeSku: `SKU-${idx}`, priceCents: 2500, inventory: 0, color: "黑色", size: 37 }],
        });
      }

      const batches: Array<{ id: string; spus: string[] }> = [];
      const browser: FirstListingBrowser = {
        observeFirstListing: vi.fn(async (_storeId, target) => ({
          spu: target.spu!,
          pendingListing: false,
          canRecolor: false,
          recolorVerified: false,
          pricesVerified: false,
          inventoryVerified: false,
          canList: false,
          listed: false,
        })),
        applyFirstListing: vi.fn(async () => "submitted" as const),
        review: vi.fn(async (_attemptId, batch) => {
          batches.push(batch);
        }),
      };

      await scanFirstListingStore(database, browser, "shop", now, { scheduled: true });
      expect(batches).toHaveLength(3);
      expect(new Set(batches.map((b) => b.id)).size).toBe(1);
      expect(batches[0]!.spus).toEqual(["SPU-1", "SPU-2", "SPU-3"]);

      const nextChecks = await database.query<{ nextCheckAt: string }>(
        "SELECT next_check_at AS \"nextCheckAt\" FROM first_listing_runs ORDER BY attempt_id",
      );
      expect(nextChecks.every((row) => row.nextCheckAt === new Date(now.getTime() + 30_000).toISOString())).toBe(true);
    } finally {
      await database.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
