import { Hono } from "hono";
import type { ProblemDetails } from "@commerce/contracts";
import type { DatabaseContext } from "./db/pool.js";
import { createMediaStorage } from "./media/storage.js";
import {
  createControlPlaneAuthMiddleware,
  createWorkerAuthMiddleware,
} from "./middleware/auth.js";
import { AppError } from "./middleware/errors.js";
import { createWorkerRoutes } from "./worker-api/routes.js";
import { createControlPlaneRoutes } from "./control-plane/routes.js";

export interface ApiAppOptions {
  dbCtx: DatabaseContext;
  mediaDir: string;
  controlPlaneToken?: string;
  internalApiToken?: string;
}

export function createApiApp(options: ApiAppOptions) {
  const mediaStorage = createMediaStorage(options.dbCtx.db, options.mediaDir);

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
    .route("/control-plane", createControlPlaneRoutes(options.dbCtx));

  return app;
}

export type AppType = ReturnType<typeof createApiApp>;
