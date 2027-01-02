import { shoeDay } from "../shoe-review.js";
import { createShoeMarketRun, storeBoards } from "../radar/shoe-market-run.js";
import { schedulerWakeBus } from "../../../schedulers.js";
import { Hono } from "hono";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import { SelectionRequestError } from "../errors.js";
import {
  batchDeleteAutoSelectionRuns,
  cancelAutoSelectionRun,
  type BatchDeleteRunsMode,
  createAutoSelectionRun,
  createSeededAutoSelectionRun,
  createTrendingProductsAutoSelectionRun,
  deleteAutoSelectionRun,
  getAutoSelectionRun,
  getKeywordsOverview,
  holdShoe,
  listAutoSelectionCandidates,
  listAutoSelectionRuns,
  parseCompetitorImportCsv,
  promoteAutoSelectionCandidate,
  refreshMarketKeywordsFromStore,
  rejectAutoSelectionCandidate,
  resumeAutoSelectionRun,
  retryAutoSelectionRunSources,
  updateAutoSelectionCandidate,
} from "../auto-selection-store.js";
import {
  reSourceAutoSelectionCandidate,
  refreshAutoSelectionCandidatePrice,
} from "../auto-selection-runner.js";
import { fetchProxiedImage } from "../image-proxy.js";
import {
  CollectionDiscoveryAuthError,
  type SelectionCollectionPort,
  type SelectionStorePort,
} from "../ports.js";
import { asObject, parseBoundedInteger, readJsonBody } from "./helpers.js";

export interface SelectionAutoSelectionRouteDeps {
  database: SchemaDatabase;
  collectionPort: SelectionCollectionPort;
  settlementFeedbackPort?: import("../ports.js").SettlementFeedbackPort;
  storePort?: SelectionStorePort;
  now: () => Date;
}

export function createAutoSelectionRoutes(deps: SelectionAutoSelectionRouteDeps) {
  return new Hono()
    .get("/shoe-day", async c => c.json(await shoeDay(deps.database,deps.now())))
    .post("/candidates/:candidateId/hold", async c => {
      const body = asObject(await readJsonBody(c));
      const item = await holdShoe(deps.database,c.req.param("candidateId"),body.note,deps.now());
      return c.json({ item });
    })
    .get("/image-proxy", async (c) => {
      const rawUrl = c.req.query("url")?.trim() ?? "";
      if (!rawUrl) {
        throw new SelectionRequestError("invalid_request", "Provide an image url query parameter.", 400);
      }
      const image = await fetchProxiedImage(rawUrl);
      return new Response(new Uint8Array(image.bytes), {
        status: 200,
        headers: {
          "content-type": image.contentType,
          "cache-control": "public, max-age=86400, stale-while-revalidate=604800",
          "x-content-type-options": "nosniff",
        },
      });
    })
    .get("/keywords", async (c) => {
      const category = c.req.query("category")?.trim() || "women_shoes";
      return c.json(await getKeywordsOverview(deps.database, category), 200);
    })
    .post("/keywords/refresh", async (c) => {
      if (!deps.storePort) {
        throw new SelectionRequestError(
          "store_service_unavailable",
          "The store service connection is not configured.",
          409,
        );
      }
      const snapshot = await refreshMarketKeywordsFromStore(
        deps.database,
        deps.storePort,
        await readJsonBody(c),
        deps.now(),
      );
      return c.json(snapshot, 200);
    })
    .post("/runs", async (c) => {
      const run = await createAutoSelectionRun(
        deps.database,
        await readJsonBody(c),
        deps.now(),
        deps.storePort,
      );
      schedulerWakeBus.notify("selection.auto");
      return c.json({ item: run }, 201);
    })
    .post("/runs/trending-products", async (c) => {
      if (!deps.storePort) {
        throw new SelectionRequestError(
          "store_service_unavailable",
          "The store service connection is not configured.",
          409,
        );
      }
      const body = asObject(await readJsonBody(c));
      if (body.category === "women_shoes" && body.threeBoards === true) {
        const now = deps.now();
        const market = await storeBoards(deps.storePort, body.storeId, body.target, now);
        const item = await createShoeMarketRun(deps.database, { ...body, market }, now, deps.settlementFeedbackPort);
        return c.json({ item }, 201);
      }
      const run = await createTrendingProductsAutoSelectionRun(
        deps.database,
        deps.storePort,
        body,
        deps.now(),
      );
      return c.json({ item: run }, 201);
    })
    .post("/runs/import-competitors", async (c) => {
      const body = asObject(await readJsonBody(c));
      if (body.market !== undefined) {
        const item = await createShoeMarketRun(deps.database, body, deps.now(), deps.settlementFeedbackPort);
        return c.json({ item }, 201);
      }
      const seeds =
        typeof body.csvText === "string"
          ? parseCompetitorImportCsv(body.csvText, (body.category ?? "women_shoes") === "women_shoes")
          : Array.isArray(body.competitors)
            ? body.competitors.filter(
                (item): item is Parameters<typeof createSeededAutoSelectionRun>[1]["seeds"][number] =>
                  Boolean(
                    item
                      && typeof item === "object"
                      && typeof (item as { canonicalUrl?: unknown }).canonicalUrl === "string",
                  ),
              )
            : [];
      const run = await createSeededAutoSelectionRun(
        deps.database,
        {
          sourceKeywordDefault: "csv-import",
          rankingTypeDefault: "manual",
          seeds,
          configBody: body,
        },
        deps.now(),
      );
      return c.json({ item: run }, 201);
    })
    .get("/runs", async (c) => {
      const limit = parseBoundedInteger(c.req.query("limit"), 20, 100);
      const offset = parseBoundedInteger(c.req.query("offset"), 0, 1_000_000);
      const status = c.req.query("status")?.trim();
      const category = c.req.query("category")?.trim();
      return c.json(
        await listAutoSelectionRuns(deps.database, {
          limit,
          offset,
          ...(status ? { status } : {}),
          ...(category ? { category } : {}),
        }),
        200,
      );
    })
    .post("/runs/batch-delete", async (c) => {
      const body = asObject(await readJsonBody(c));
      const runIds = Array.isArray(body.runIds)
        ? body.runIds.filter((id): id is string => typeof id === "string")
        : undefined;
      const mode: BatchDeleteRunsMode | undefined =
        body.mode === "completed_reviewed" || body.mode === "failed_or_cancelled"
          ? body.mode
          : undefined;
      return c.json(
        await batchDeleteAutoSelectionRuns(deps.database, {
          ...(runIds ? { runIds } : {}),
          ...(mode ? { mode } : {}),
        }),
        200,
      );
    })
    .get("/runs/:runId", async (c) => {
      const runId = decodeURIComponent(c.req.param("runId"));
      const run = await getAutoSelectionRun(deps.database, runId);
      if (!run) {
        throw new SelectionRequestError("not_found", "The auto selection run does not exist.", 404);
      }
      return c.json({ item: run }, 200);
    })
    .post("/runs/:runId/resume", async (c) => {
      const runId = decodeURIComponent(c.req.param("runId"));
      const run = await resumeAutoSelectionRun(deps.database, runId, deps.now());
      return c.json({ item: run }, 200);
    })
    .post("/runs/:runId/cancel", async (c) => {
      const runId = decodeURIComponent(c.req.param("runId"));
      const run = await cancelAutoSelectionRun(deps.database, runId, deps.now());
      return c.json({ item: run }, 200);
    })
    .delete("/runs/:runId", async (c) => {
      const runId = decodeURIComponent(c.req.param("runId"));
      return c.json(await deleteAutoSelectionRun(deps.database, runId), 200);
    })
    .post("/runs/:runId/sources/retry", async (c) => {
      const runId = decodeURIComponent(c.req.param("runId"));
      const body = await readJsonBody(c).catch(() => ({}));
      const run = await retryAutoSelectionRunSources(
        deps.database,
        runId,
        body,
        deps.now(),
        deps.storePort,
      );
      return c.json({ item: run }, 200);
    })
    .get("/candidates", async (c) => {
      const recommendedParam = c.req.query("recommended");
      const weightEstimatedParam = c.req.query("weightEstimated");
      const reviewStatusParam = c.req.query("reviewStatus");
      const filterStatusParam = c.req.query("filterStatus");
      const runIdParam = c.req.query("runId");
      const result = await listAutoSelectionCandidates(deps.database, {
        ...(runIdParam ? { runId: runIdParam } : {}),
        ...(recommendedParam === "true" || recommendedParam === "false"
          ? { recommended: recommendedParam === "true" }
          : {}),
        ...(weightEstimatedParam === "true" || weightEstimatedParam === "false"
          ? { weightEstimated: weightEstimatedParam === "true" }
          : {}),
        ...(reviewStatusParam === "pending" || reviewStatusParam === "promoted" || reviewStatusParam === "rejected"
          ? { reviewStatus: reviewStatusParam }
          : {}),
        ...(filterStatusParam === "passed" || filterStatusParam === "filtered_out"
          ? { filterStatus: filterStatusParam }
          : {}),
        limit: parseBoundedInteger(c.req.query("limit"), 50, 200),
        offset: parseBoundedInteger(c.req.query("offset"), 0, 1_000_000),
      });
      return c.json(result, 200);
    })
    .patch("/candidates/:candidateId", async (c) => {
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      const item = await updateAutoSelectionCandidate(
        deps.database,
        candidateId,
        await readJsonBody(c),
        deps.now(),
      );
      return c.json({ item }, 200);
    })
    .post("/candidates/:candidateId/re-source", async (c) => {
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      try {
        const item = await reSourceAutoSelectionCandidate(
          deps.database,
          candidateId,
          deps.now(),
          deps.collectionPort,
        );
        return c.json({ item }, 200);
      } catch (error) {
        if (error instanceof CollectionDiscoveryAuthError) {
          return c.json(
            {
              code: "source_auth_required",
              platform: error.platform,
              recoveryUrl: error.recoveryUrl,
              detail: error.message,
            },
            409,
          );
        }
        throw error;
      }
    })
    .post("/candidates/:candidateId/refresh-price", async (c) => {
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      try {
        const item = await refreshAutoSelectionCandidatePrice(
          deps.database,
          candidateId,
          deps.now(),
          deps.collectionPort,
        );
        return c.json({ item }, 200);
      } catch (error) {
        if (error instanceof CollectionDiscoveryAuthError) {
          return c.json(
            {
              code: "source_auth_required",
              platform: error.platform,
              recoveryUrl: error.recoveryUrl,
              detail: error.message,
            },
            409,
          );
        }
        throw error;
      }
    })
    .post("/candidates/:candidateId/promote", async (c) => {
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      const body = await readJsonBody(c).catch(() => ({}));
      const result = await promoteAutoSelectionCandidate(
        deps.database,
        candidateId,
        body,
        deps.now(),
        deps.collectionPort,
      );
      return c.json(result, 201);
    })
    .post("/candidates/:candidateId/reject", async (c) => {
      const candidateId = decodeURIComponent(c.req.param("candidateId"));
      const rawBody = asObject(await readJsonBody(c).catch(() => ({})));
      const reason =
        rawBody.reason === "infringement" ||
        rawBody.reason === "craft_unsupported" ||
        rawBody.reason === "wrong_category" ||
        rawBody.reason === "temporary"
          ? rawBody.reason
          : undefined;
      const cooldownDays =
        typeof rawBody.cooldownDays === "number" &&
        Number.isInteger(rawBody.cooldownDays) &&
        rawBody.cooldownDays >= 1
          ? Math.min(3650, rawBody.cooldownDays)
          : undefined;
      const item = await rejectAutoSelectionCandidate(
        deps.database,
        candidateId,
        deps.now(),
        {
          batch: rawBody.batch === true,
          confirmed: rawBody.confirmed === true,
          ...(reason ? { reason } : {}),
          ...(cooldownDays !== undefined ? { cooldownDays } : {}),
        },
      );
      return c.json({ item }, 200);
    });
}
