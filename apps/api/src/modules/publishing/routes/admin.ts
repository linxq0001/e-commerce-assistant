import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import {
  localPlatformCategoryCatalog,
  syncPlatformCategoryCatalog,
  type LocalPlatformCategoryCatalog,
} from "../platform-category-catalog.js";
import { supportedScopeLeaves } from "../platform-category-resolver.js";
import {
  cancelCategoryCollectionJobs,
  categoryCollectionProgress,
  enqueueCategoryCollectionJobs,
} from "../platform-rule-prefetch.js";
import { setSubmissionMode } from "../publication-lifecycle.js";
import {
  createPublishingBackup,
  PublishingBackupError,
  restorePublishingBackup,
} from "../publishing-backup.js";
import type { PublishingAdapters, TargetPlatform } from "../publishing-browser.js";
import {
  listPublishingOperations,
  recordPublishingOperation,
} from "../publishing-operation-log.js";
import { syncTargetStoreConnections } from "../store-connection-recovery.js";
import type { StoreServiceClient } from "../store-service-client.js";
import {
  connectTargetStore,
  createTargetStore,
  deleteTargetStore,
  ensureTargetStoreCanBeDeleted,
  listTargetStores,
  PublishingRequestError,
  readTargetStoreRules,
  setTargetStoreDefaults,
} from "../target-store.js";
import { asObject, readBinaryBody, readJsonBody, requireIdempotencyKey } from "./helpers.js";

export interface PublishingAdminRouteDeps {
  database: SchemaDatabase;
  dataDir: string;
  adapters: PublishingAdapters;
  storePort?: StoreServiceClient;
  now: () => Date;
}

function catalogSummary(catalog: LocalPlatformCategoryCatalog) {
  const supportedLeaves = supportedScopeLeaves(catalog.categories);
  return {
    platform: catalog.platform,
    categoryCount: catalog.categories.length,
    leafCount: catalog.categories.filter((category) => category.leaf !== false).length,
    supportedLeafCount: supportedLeaves.length,
    ...(catalog.syncedAt ? { syncedAt: catalog.syncedAt } : {}),
    ...(catalog.sourceStoreId ? { sourceStoreId: catalog.sourceStoreId } : {}),
    ...(catalog.parserVersion ? { parserVersion: catalog.parserVersion } : {}),
    ...(catalog.truncated !== undefined ? { truncated: catalog.truncated } : {}),
    ...(catalog.nodeCount !== undefined ? { nodeCount: catalog.nodeCount } : {}),
    ...(catalog.readSource ? { readSource: catalog.readSource } : {}),
  };
}

export function createPublishingAdminRoutes(deps: PublishingAdminRouteDeps) {
  return new Hono()
    .get("/operations", async (c) => {
      const limit = Number(c.req.query("limit") ?? "100");
      return c.json(
        {
          items: await listPublishingOperations(deps.database, {
            limit: Number.isFinite(limit) ? limit : 100,
            service: c.req.query("service") ?? null,
            action: c.req.query("action") ?? null,
            from: c.req.query("from") ?? null,
            to: c.req.query("to") ?? null,
            result: c.req.query("result") ?? null,
          }),
        },
        200,
      );
    })
    .get("/target-stores", async (c) => {
      if (deps.storePort) {
        await syncTargetStoreConnections(deps.database, deps.storePort).catch(() => 0);
      }
      return c.json({ items: await listTargetStores(deps.database) }, 200);
    })
    .post("/backups", async () => {
      const archive = await createPublishingBackup(deps.database, deps.dataDir, deps.now());
      await recordPublishingOperation(
        deps.database,
        "backup_created",
        "publishing_service",
        "local",
        {},
        deps.now(),
      );
      return new Response(new Uint8Array(archive), {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-disposition": "attachment; filename=publishing-service-backup.zip",
        },
      });
    })
    .post("/restores", async (c) => {
      try {
        await restorePublishingBackup(deps.database, deps.dataDir, await readBinaryBody(c));
        await recordPublishingOperation(
          deps.database,
          "backup_restored",
          "publishing_service",
          "local",
          {},
          deps.now(),
        );
        return c.json({ restored: true }, 200);
      } catch (error) {
        if (error instanceof PublishingBackupError) {
          throw new PublishingRequestError(
            error.code,
            error.message,
            error.status,
          );
        }
        throw error;
      }
    })
    .post("/target-stores", async (c) => {
      const idempotencyKey = requireIdempotencyKey(c);
      const body = await readJsonBody(c);
      const bodyObj = asObject(body);
      let storeId: string = randomUUID();
      let createdInStoreService = false;
      if (deps.storePort && bodyObj.platform === "shein-us-marketplace") {
        const remote = await deps.storePort.createStore(body, idempotencyKey, storeId);
        if (remote.idempotent && remote.storeId) storeId = remote.storeId;
        createdInStoreService = !remote.idempotent;
      }
      let result: Awaited<ReturnType<typeof createTargetStore>>;
      try {
        result = await createTargetStore(deps.database, body, idempotencyKey, deps.now(), storeId);
      } catch (error) {
        if (createdInStoreService && deps.storePort) {
          await deps.storePort.deleteStore(storeId).catch(() => undefined);
        }
        throw error;
      }
      await recordPublishingOperation(
        deps.database,
        "target_store_created",
        "target_store",
        result.storeId,
        { idempotent: result.idempotent },
        deps.now(),
      );
      return c.json(result, result.idempotent ? 200 : 201);
    })
    .post("/target-stores/:storeId/connect", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const result = await connectTargetStore(
        deps.database,
        deps.dataDir,
        deps.adapters,
        storeId,
        deps.now(),
        deps.storePort,
      );
      await recordPublishingOperation(
        deps.database,
        "target_store_connection_checked",
        "target_store",
        result.storeId,
        { status: result.status },
        deps.now(),
      );
      if (result.recovery) {
        if (result.recovery.status === "waiting_login" || result.recovery.status === "connected") {
          return c.json(
            {
              storeId: result.storeId,
              status: result.status,
              recovery: result.recovery,
            },
            202,
          );
        }
        throw new PublishingRequestError(
          result.recovery.detailCode ?? result.recovery.status,
          "The store connection recovery needs attention.",
          409,
        );
      }
      if (result.status === "needs_login") {
        throw new PublishingRequestError(
          "store_connection_needs_login",
          "Complete login in the visible browser.",
          409,
        );
      }
      return c.json(result, 200);
    })
    .post("/target-stores/:storeId/rules", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const body = asObject(await readJsonBody(c));
      const result = await readTargetStoreRules(
        deps.database,
        deps.dataDir,
        deps.adapters,
        storeId,
        body.categoryId,
        deps.now(),
        deps.storePort ? { storeService: deps.storePort } : {},
      );
      await recordPublishingOperation(
        deps.database,
        "platform_rules_read",
        "target_store",
        storeId,
        { categoryId: result.categoryId, ruleVersionId: result.ruleVersionId },
        deps.now(),
      );
      return c.json(result, 201);
    })
    .post("/category-catalogs/:platform/sync", async (c) => {
      const platform = decodeURIComponent(c.req.param("platform")) as TargetPlatform;
      const body = asObject(await readJsonBody(c).catch(() => ({})));
      const catalog = await syncPlatformCategoryCatalog(
        deps.database,
        deps.dataDir,
        deps.adapters,
        platform,
        deps.now(),
        {
          ...(typeof body.storeId === "string" ? { storeId: body.storeId } : {}),
          ...(deps.storePort ? { storeService: deps.storePort } : {}),
        },
      );
      await recordPublishingOperation(
        deps.database,
        "platform_category_catalog_synced",
        "platform",
        platform,
        {
          categoryCount: catalog.categories.length,
          truncated: catalog.truncated === true,
        },
        deps.now(),
        catalog.truncated === true ? "failed" : "succeeded",
      );
      return c.json(catalogSummary(catalog), 200);
    })
    .get("/category-catalogs/:platform", async (c) => {
      const platform = decodeURIComponent(c.req.param("platform"));
      const catalog = await localPlatformCategoryCatalog(deps.database, platform);
      return c.json(
        {
          ...catalogSummary(catalog),
          collection: await categoryCollectionProgress(deps.database, platform),
        },
        200,
      );
    })
    .post("/category-collections/cancel", async (c) => {
      const body = asObject(await readJsonBody(c).catch(() => ({})));
      const platform =
        typeof body.platform === "string" && body.platform
          ? body.platform
          : "shein-us-marketplace";
      const cancelled = await cancelCategoryCollectionJobs(deps.database, platform, deps.now());
      await recordPublishingOperation(
        deps.database,
        "platform_category_collection_cancelled",
        "platform",
        platform,
        { cancelled },
        deps.now(),
      );
      return c.json({ platform, cancelled }, 200);
    })
    .post("/category-collections", async (c) => {
      const body = asObject(await readJsonBody(c));
      if (typeof body.storeId !== "string" || !body.storeId) {
        throw new PublishingRequestError(
          "invalid_request",
          "Choose the store that reads the category fields.",
          400,
        );
      }
      if (body.category !== undefined && typeof body.category !== "string") {
        throw new PublishingRequestError(
          "invalid_request",
          "The category must be a category ID or name.",
          400,
        );
      }
      const store = await deps.database.queryOne<{
        storeId: string;
        platform: TargetPlatform;
        name: string;
      }>(
        `SELECT store_id AS "storeId", platform, name FROM target_stores WHERE store_id = $1`,
        [body.storeId],
      );
      if (!store) {
        throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
      }
      const local = await localPlatformCategoryCatalog(deps.database, store.platform);
      let catalog = local;
      let catalogSyncSkipped: string | undefined;
      try {
        catalog = await syncPlatformCategoryCatalog(
          deps.database,
          deps.dataDir,
          deps.adapters,
          store.platform,
          deps.now(),
          {
            storeId: store.storeId,
            ...(deps.storePort ? { storeService: deps.storePort } : {}),
          },
        );
      } catch (error) {
        if (!local.categories.length || !(error instanceof PublishingRequestError)) throw error;
        catalogSyncSkipped = error.code;
      }
      const plan = await enqueueCategoryCollectionJobs(
        deps.database,
        store.platform,
        {
          storeId: store.storeId,
          refresh: body.refresh === true,
          ...(typeof body.category === "string" && body.category.trim()
            ? { category: body.category.trim() }
            : {}),
        },
        deps.now(),
      );
      await recordPublishingOperation(
        deps.database,
        "platform_category_collection_queued",
        "target_store",
        store.storeId,
        {
          catalogNodeCount: catalog.categories.length,
          truncated: catalog.truncated === true,
          ...(catalogSyncSkipped ? { catalogSyncSkipped } : {}),
          ...plan,
        },
        deps.now(),
        catalog.truncated === true ? "failed" : "succeeded",
      );
      return c.json(
        {
          storeId: store.storeId,
          name: store.name,
          platform: store.platform,
          ...plan,
          ...(catalogSyncSkipped ? { catalogSyncSkipped } : {}),
          catalog: catalogSummary(catalog),
          collection: await categoryCollectionProgress(deps.database, store.platform),
        },
        201,
      );
    })
    .post("/target-stores/:storeId/submission-mode", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const result = await setSubmissionMode(
        deps.database,
        storeId,
        await readJsonBody(c),
        deps.now(),
      );
      await recordPublishingOperation(
        deps.database,
        "submission_mode_changed",
        "target_store",
        storeId,
        { mode: result.submissionMode, gateAttemptId: result.gateAttemptId ?? null },
        deps.now(),
      );
      return c.json(result, 200);
    })
    .put("/target-stores/:storeId/defaults", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      const result = await setTargetStoreDefaults(deps.database, storeId, await readJsonBody(c));
      await recordPublishingOperation(
        deps.database,
        "target_store_defaults_changed",
        "target_store",
        storeId,
        {},
        deps.now(),
      );
      return c.json(result, 200);
    })
    .delete("/target-stores/:storeId", async (c) => {
      const storeId = decodeURIComponent(c.req.param("storeId"));
      await ensureTargetStoreCanBeDeleted(deps.database, storeId);
      if (deps.storePort) await deps.storePort.deleteStore(storeId);
      await deleteTargetStore(deps.database, deps.dataDir, storeId);
      return c.json({ deleted: true, storeId }, 200);
    });
}
