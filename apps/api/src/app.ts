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
import { createMaintenanceRoutes } from "./modules/maintenance/routes.js";
import { createHttpMaintenanceStorePort } from "./modules/maintenance/store-port.js";
import type { MaintenanceStorePort } from "./modules/maintenance/types.js";
import { createSettlementModule } from "./modules/settlement/routes.js";
import {
  createHttpSelectionPricingPort,
  createHttpStoreCommercePort,
  type SettlementSelectionPricingPort,
  type SettlementStoreCommercePort,
} from "./modules/settlement/ports.js";

export interface ApiAppOptions {
  dbCtx: DatabaseContext;
  mediaDir: string;
  controlPlaneToken?: string;
  internalApiToken?: string;
  now?: () => Date;
  maintenanceStorePort?: MaintenanceStorePort;
  settlementSelectionPricingPort?: SettlementSelectionPricingPort;
  settlementStoreCommercePort?: SettlementStoreCommercePort;
}

export function createApiApp(options: ApiAppOptions) {
  const mediaStorage = createMediaStorage(options.dbCtx.db, options.mediaDir);
  const collectionDb = createSchemaDatabase(options.dbCtx.pool, "collection");
  const maintenanceDb = createSchemaDatabase(options.dbCtx.pool, "maintenance");
  const settlementDb = createSchemaDatabase(options.dbCtx.pool, "settlement");
  const now = options.now ?? (() => new Date());

  const maintenanceStorePort =
    options.maintenanceStorePort
    ?? createHttpMaintenanceStorePort({
      baseUrl: process.env.STORE_SERVICE_URL?.trim() || "http://127.0.0.1:4104",
      token: process.env.STORE_SERVICE_TOKEN?.trim() || "",
      ...(process.env.SHEIN_OPENAPI_SERVICE_URL?.trim()
        ? { openApiBaseUrl: process.env.SHEIN_OPENAPI_SERVICE_URL.trim() }
        : {}),
      ...(process.env.INTERNAL_API_TOKEN?.trim()
        ? { internalToken: process.env.INTERNAL_API_TOKEN.trim() }
        : {}),
    });

  const settlementSelectionPricingPort =
    options.settlementSelectionPricingPort
    ?? createHttpSelectionPricingPort({
      baseUrl: process.env.SELECTION_SERVICE_URL?.trim() || "http://127.0.0.1:4103",
      token: process.env.SELECTION_SERVICE_TOKEN?.trim() || "",
    });

  const settlementStoreCommercePort =
    options.settlementStoreCommercePort
    ?? createHttpStoreCommercePort({
      baseUrl: process.env.STORE_SERVICE_URL?.trim() || "http://127.0.0.1:4104",
      token: process.env.STORE_SERVICE_TOKEN?.trim() || "",
      ...(process.env.SHEIN_OPENAPI_SERVICE_URL?.trim()
        ? { openApiBaseUrl: process.env.SHEIN_OPENAPI_SERVICE_URL.trim() }
        : {}),
      ...(process.env.INTERNAL_API_TOKEN?.trim()
        ? { internalToken: process.env.INTERNAL_API_TOKEN.trim() }
        : {}),
    });

  const collectionRouter = createCollectionRoutes({
    database: collectionDb,
    appDb: options.dbCtx.db,
    mediaDir: options.mediaDir,
    now,
  });

  const maintenanceRouter = createMaintenanceRoutes({
    database: maintenanceDb,
    storePort: maintenanceStorePort,
    now,
  });

  const settlementModule = createSettlementModule({
    database: settlementDb,
    selectionPricingPort: settlementSelectionPricingPort,
    storeCommercePort: settlementStoreCommercePort,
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
    .route("/worker", createWorkerRoutes(options.dbCtx, mediaStorage))
    .route("/control-plane", createControlPlaneRoutes(options.dbCtx))
    .route("/collection", collectionRouter)
    .route("/maintenance", maintenanceRouter)
    .route("/settlement", settlementModule.router);

  return app;
}

export type AppType = ReturnType<typeof createApiApp>;
