import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { AppError } from "../middleware/errors.js";
import { SelectionRequestError } from "../modules/selection/errors.js";
import { createRadarRoutes } from "../modules/selection/routes/radar.js";
import type { WorkerRoutesOptions } from "./types.js";

const workerRadarExecuteSchema = z.object({
  method: z.literal("POST").default("POST"),
  path: z.string().min(1),
  body: z.record(z.string(), z.unknown()).default({}),
});

export function createWorkerRadarRoutes(options: WorkerRoutesOptions = {}) {
  const now = options.now ?? (() => new Date());

  return new Hono().post(
    "/selection/radar/execute",
    zValidator("json", workerRadarExecuteSchema),
    async (c) => {
      if (!options.selectionDb || !options.selectionCollectionPort) {
        throw new AppError({
          status: 503,
          code: "selection_radar_unavailable",
          title: "Selection radar context unavailable",
          detail: "Selection schema or collection port is not attached to worker routes.",
        });
      }
      const input = c.req.valid("json");
      const normalizedPath = input.path.startsWith("/") ? input.path : `/${input.path}`;
      if (!normalizedPath.startsWith("/v2/radar/")) {
        throw new AppError({
          status: 400,
          code: "unsupported_radar_path",
          title: "Unsupported radar path",
          detail: `Expected /v2/radar/* path, received: ${input.path}`,
        });
      }
      const subPath = normalizedPath.slice("/v2/radar".length) || "/";
      const radarApp = new Hono();
      radarApp.onError((err, errCtx) => {
        if (err instanceof SelectionRequestError) {
          return errCtx.json(
            {
              code: err.code,
              detail: err.message,
            },
            err.status as 400 | 401 | 403 | 404 | 409 | 422 | 500 | 503,
          );
        }
        const message = err instanceof Error ? err.message : String(err);
        return errCtx.json({ code: "internal_error", detail: message }, 500);
      });
      radarApp.route(
        "/",
        createRadarRoutes({
          database: options.selectionDb,
          collectionPort: options.selectionCollectionPort,
          ...(options.selectionStorePort ? { storePort: options.selectionStorePort } : {}),
          ...(options.selectionSettlementFeedbackPort
            ? { settlementFeedbackPort: options.selectionSettlementFeedbackPort }
            : {}),
          radarExecuteInline: true,
          now,
        }),
      );
      const response = await radarApp.request(`http://in-process.local${subPath}`, {
        method: input.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input.body),
      });
      const text = await response.text();
      let parsedBody: unknown = text;
      try {
        parsedBody = text ? JSON.parse(text) : null;
      } catch {
        parsedBody = text;
      }
      return c.json({ status: response.status, body: parsedBody }, 200);
    },
  );
}
