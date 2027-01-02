import { resolve } from "node:path";
import { Hono } from "hono";
import type { ProblemDetails } from "@commerce/contracts";
import type { DatabaseContext } from "./db/pool.js";
import { createSchemaDatabase } from "./db/schema-db.js";
import { createMediaStorage } from "./media/storage.js";
import {
  createControlPlaneAuthMiddleware,
  createWorkerAuthMiddleware,
} from "./middleware/auth.js";
import { AppError } from "./middleware/errors.js";
import { createWorkerRoutes } from "./worker-api/routes.js";
import { createControlPlaneRoutes } from "./control-plane/routes.js";
import { createCollectionRoutes } from "./modules/collection/routes.js";
import type { Miaoshou1688RuntimeOptions } from "./modules/collection/miaoshou-1688-runner.js";
import { createLogisticsRoutes } from "./modules/logistics/routes.js";
import type { MiaoshouOpenApiConfig } from "./modules/logistics/miaoshou-openapi.js";
import { createMaintenanceRoutes } from "./modules/maintenance/routes.js";
import type { MaintenanceCatalogPort, MaintenanceStorePort } from "./modules/maintenance/types.js";
import {
  matchOnlineProductsByCodes,
  patchOnlineProductAfterOperation,
  queryOnlineProductsForOperations,
} from "./modules/settlement/product-daily-store.js";
import { triggerReadOnlyInspectionOnFirstListing } from "./modules/marketing/ingestion.js";
import { createMarketingRoutes } from "./modules/marketing/routes.js";
import {
  createInProcessCloudPublishingAdapters,
  createInProcessPublishingCollectionPort,
  createInProcessPublishingSelectionPort,
  createInProcessPublishingStorePort,
  createInProcessSelectionPublishingPort,
} from "./modules/publishing/ports.js";
import type { PublishingAdapters } from "./modules/publishing/publishing-browser.js";
import {
  createPlatformDraftAi,
  type PlatformDraftAiBoundary,
} from "./modules/publishing/platform-draft-ai.js";
import { createPublishingRoutes } from "./modules/publishing/routes/index.js";
import {
  createInProcessSelectionCollectionPort,
  createInProcessSelectionPricingPort,
  createInProcessSelectionStorePort,
  createInProcessSettlementFeedbackPort,
  type SelectionCollectionPort,
  type SelectionPublishingPort,
  type SelectionStorePort,
  type SettlementFeedbackPort,
} from "./modules/selection/ports.js";
import { createSelectionRoutes } from "./modules/selection/routes/index.js";
import { createSettlementModule } from "./modules/settlement/routes.js";
import type {
  SettlementSelectionPricingPort,
  SettlementStoreCommercePort,
} from "./modules/settlement/ports.js";
import {
  createSheinOpenApiClient,
  createSheinOpenApiConfigFromEnv,
  type SheinOpenApiClient,
} from "./modules/store/openapi/index.js";
import {
  createInProcessMaintenanceStorePort,
  createInProcessSettlementStoreCommercePort,
} from "./modules/store/ports.js";
import { createStoreModule } from "./modules/store/routes/index.js";

export interface ApiAppOptions {
  dbCtx: DatabaseContext;
  mediaDir: string;
  publishingDataDir?: string;
  publishingAdapters?: PublishingAdapters;
  publishingCategoryAi?: PlatformDraftAiBoundary;
  publishingBatchPublishExecuteInline?: boolean;
  logisticsExportDir?: string;
  miaoshouOpenApiConfig?: MiaoshouOpenApiConfig;
  miaoshou1688?: Miaoshou1688RuntimeOptions;
  controlPlaneToken?: string;
  internalApiToken?: string;
  now?: () => Date;
  sheinOpenApi?: SheinOpenApiClient;
  maintenanceStorePort?: MaintenanceStorePort;
  selectionCollectionPort?: SelectionCollectionPort;
  selectionPublishingPort?: SelectionPublishingPort;
  selectionStorePort?: SelectionStorePort;
  selectionSettlementFeedbackPort?: SettlementFeedbackPort;
  selectionRadarExecuteInline?: boolean;
  settlementSelectionPricingPort?: SettlementSelectionPricingPort;
  settlementStoreCommercePort?: SettlementStoreCommercePort;
}

export function createApiApp(options: ApiAppOptions) {
  const mediaStorage = createMediaStorage(options.dbCtx.db, options.mediaDir);
  const collectionDb = createSchemaDatabase(options.dbCtx.pool, "collection");
  const logisticsDb = createSchemaDatabase(options.dbCtx.pool, "logistics");
  const maintenanceDb = createSchemaDatabase(options.dbCtx.pool, "maintenance");
  const marketingDb = createSchemaDatabase(options.dbCtx.pool, "marketing");
  const publishingDb = createSchemaDatabase(options.dbCtx.pool, "publishing");
  const selectionDb = createSchemaDatabase(options.dbCtx.pool, "selection");
  const settlementDb = createSchemaDatabase(options.dbCtx.pool, "settlement");
  const storeDb = createSchemaDatabase(options.dbCtx.pool, "store");
  const now = options.now ?? (() => new Date());
  const publishingDataDir = options.publishingDataDir ?? resolve(options.mediaDir, "../publishing-data");

  const envOpenApiConfig = options.sheinOpenApi ? undefined : createSheinOpenApiConfigFromEnv();
  const sheinOpenApi =
    options.sheinOpenApi ?? (envOpenApiConfig ? createSheinOpenApiClient(envOpenApiConfig) : undefined);

  const maintenanceStorePort =
    options.maintenanceStorePort
    ?? createInProcessMaintenanceStorePort({
      database: storeDb,
      ...(sheinOpenApi ? { sheinOpenApi } : {}),
    });

  const miaoshou1688Runtime: Miaoshou1688RuntimeOptions | undefined =
    options.miaoshou1688 || options.miaoshouOpenApiConfig
      ? {
          ...(options.miaoshouOpenApiConfig
            ? { miaoshouOpenApiConfig: options.miaoshouOpenApiConfig }
            : {}),
          ...options.miaoshou1688,
        }
      : undefined;

  const selectionCollectionPort =
    options.selectionCollectionPort
    ?? createInProcessSelectionCollectionPort({
      collectionDb,
      appDb: options.dbCtx.db,
      mediaDir: options.mediaDir,
      ...(miaoshou1688Runtime ? { miaoshou1688: miaoshou1688Runtime } : {}),
      now,
    });

  const publishingCollectionPort = createInProcessPublishingCollectionPort({
    collectionDb,
    mediaDir: options.mediaDir,
  });

  const publishingSelectionPort = createInProcessPublishingSelectionPort({
    selectionDb,
  });

  const publishingStorePort = createInProcessPublishingStorePort({
    storeDb,
    appDb: options.dbCtx.db,
    ...(sheinOpenApi ? { sheinOpenApi } : {}),
    now,
  });

  const publishingAdapters =
    options.publishingAdapters
    ?? createInProcessCloudPublishingAdapters({
      storeDb,
      ...(sheinOpenApi ? { sheinOpenApi } : {}),
      appDb: options.dbCtx.db,
      now,
    });

  const selectionPublishingPort =
    options.selectionPublishingPort
    ?? createInProcessSelectionPublishingPort({
      publishingDb,
      dataDir: publishingDataDir,
      collectionPort: publishingCollectionPort,
      selectionPort: publishingSelectionPort,
      adapters: publishingAdapters, storePort: publishingStorePort,
      now,
    });

  const settlementSelectionPricingPort =
    options.settlementSelectionPricingPort
    ?? createInProcessSelectionPricingPort({ selectionDb, collectionDb });

  const selectionStorePort =
    options.selectionStorePort
    ?? createInProcessSelectionStorePort({ storeDb, appDb: options.dbCtx.db });

  const selectionSettlementFeedbackPort =
    options.selectionSettlementFeedbackPort
    ?? createInProcessSettlementFeedbackPort({
      settlementDb,
      selectionPricingPort: settlementSelectionPricingPort,
    });

  const settlementStoreCommercePort =
    options.settlementStoreCommercePort
    ?? createInProcessSettlementStoreCommercePort({
      database: storeDb,
      ...(sheinOpenApi ? { sheinOpenApi } : {}),
    });

  const collectionRouter = createCollectionRoutes({
    database: collectionDb,
    appDb: options.dbCtx.db,
    mediaDir: options.mediaDir,
    ...(miaoshou1688Runtime ? { miaoshou1688: miaoshou1688Runtime } : {}),
    now,
  });

  const maintenanceCatalogPort: MaintenanceCatalogPort = {
    queryProducts: (filter) => queryOnlineProductsForOperations(settlementDb, filter),
    matchProductsByCodes: (input) => matchOnlineProductsByCodes(settlementDb, input),
    patchProductAfterOperation: (patch, at) => patchOnlineProductAfterOperation(settlementDb, patch, at),
  };

  const maintenanceRouter = createMaintenanceRoutes({
    database: maintenanceDb,
    storePort: maintenanceStorePort,
    catalogPort: maintenanceCatalogPort,
    now,
  });

  const settlementModule = createSettlementModule({
    database: settlementDb,
    appDb: options.dbCtx.db,
    selectionPricingPort: settlementSelectionPricingPort,
    storeCommercePort: settlementStoreCommercePort,
    now,
  });

  const storeModule = createStoreModule({
    database: storeDb,
    appDb: options.dbCtx.db,
    ...(sheinOpenApi ? { sheinOpenApi } : {}),
    now,
  });

  const logisticsRouter = createLogisticsRoutes({
    database: logisticsDb,
    exportDir: options.logisticsExportDir ?? resolve(options.mediaDir, "../logistics-exports"),
    ...(options.miaoshouOpenApiConfig ? { miaoshouOpenApiConfig: options.miaoshouOpenApiConfig } : {}),
    now,
  });

  const publishingCategoryAi = options.publishingCategoryAi ?? createPlatformDraftAi();

  const onFirstListingListed = async (event: {
    storeId: string;
    attemptId: string;
    spu: string;
    skcNames: string[];
    listedAt: Date;
  }) => {
    await triggerReadOnlyInspectionOnFirstListing({
      appDb: options.dbCtx.db,
      storeDb,
      storeId: event.storeId,
      spu: event.spu,
      skcNames: event.skcNames,
      now: event.listedAt,
    });
  };

  const publishingRouter = createPublishingRoutes({
    database: publishingDb,
    appDb: options.dbCtx.db,
    dataDir: publishingDataDir,
    adapters: publishingAdapters,
    collectionPort: publishingCollectionPort,
    selectionPort: publishingSelectionPort,
    storePort: publishingStorePort,
    onFirstListingListed,
    ...(publishingCategoryAi ? { categoryAi: publishingCategoryAi } : {}),
    ...(options.publishingBatchPublishExecuteInline !== undefined
      ? { batchPublishExecuteInline: options.publishingBatchPublishExecuteInline }
      : {}),
    now,
  });

  const selectionRouter = createSelectionRoutes({
    database: selectionDb,
    appDb: options.dbCtx.db,
    collectionPort: selectionCollectionPort,
    ...(selectionPublishingPort ? { publishingPort: selectionPublishingPort } : {}),
    storePort: selectionStorePort,
    settlementFeedbackPort: selectionSettlementFeedbackPort,
    ...(options.selectionRadarExecuteInline !== undefined
      ? { radarExecuteInline: options.selectionRadarExecuteInline }
      : {}),
    now,
  });

  const marketingRouter = createMarketingRoutes({
    marketingDb,
    storeDb,
    publishingDb,
    selectionDb,
    appDb: options.dbCtx.db,
    ...(sheinOpenApi ? { sheinOpenApi } : {}),
    now,
  });

  const app = new Hono()
    .basePath("/api")
    .onError((error, c) => {
      if (error instanceof AppError) {
        return c.json(error.toProblemDetails(), error.status as 400);
      }
      const message = error instanceof Error ? error.message : "Unexpected server error";
      const problem: ProblemDetails = {
        type: "urn:commerce-assistant:problem:internal_error",
        title: "Internal server error",
        status: 500,
        code: "internal_error",
        detail: message,
        retryable: false,
      };
      return c.json(problem, 500);
    })
    .use(
      "*",
      createControlPlaneAuthMiddleware(
        () => options.controlPlaneToken ?? process.env.CONTROL_PLANE_ACCESS_TOKEN,
      ),
    )
    .use(
      "/worker/*",
      createWorkerAuthMiddleware(
        () => options.internalApiToken ?? process.env.INTERNAL_API_TOKEN,
      ),
    )
    .get("/health", async (c) => {
      await options.dbCtx.pool.query("SELECT 1");
      return c.json({ status: "available", service: "api", database: "ready" }, 200);
    })
    .route(
      "/worker",
      createWorkerRoutes(options.dbCtx, mediaStorage, {
        collectionDb,
        storeDb,
        logisticsDb,
        settlementDb,
        selectionDb,
        marketingDb,
        ...(sheinOpenApi ? { sheinOpenApi } : {}),
        selectionCollectionPort,
        selectionStorePort,
        selectionSettlementFeedbackPort,
        publishingDb,
        publishingDataDir,
        publishingAdapters,
        publishingCollectionPort,
        publishingSelectionPort,
        publishingStorePort,
        logisticsExportDir: options.logisticsExportDir ?? resolve(options.mediaDir, "../logistics-exports"),
        ...(options.miaoshouOpenApiConfig ? { miaoshouOpenApiConfig: options.miaoshouOpenApiConfig } : {}),
        mediaDir: options.mediaDir,
        now,
      }),
    )
    .route("/control-plane", createControlPlaneRoutes(options.dbCtx))
    .route("/collection", collectionRouter)
    .route("/logistics", logisticsRouter)
    .route("/maintenance", maintenanceRouter)
    .route("/marketing", marketingRouter)
    .route("/publishing", publishingRouter)
    .route("/selection", selectionRouter)
    .route("/settlement", settlementModule.router)
    .route("/stores", storeModule.storesRouter)
    .route("/", storeModule.browserSettingsRouter)
    .route("/", storeModule.openApiCallbackRouter);

  return app;
}

export type AppType = ReturnType<typeof createApiApp>;
