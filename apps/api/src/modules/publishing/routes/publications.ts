import { Hono } from "hono";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import {
  cancelPublicationTask,
  pausePublicationTask,
  resumePublicationTask,
} from "../publication-control.js";
import {
  evaluateStorePublicationEligibility,
  listPublicationBlocks,
  listPublicationHistory,
  removePublicationHistory,
} from "../publication-history.js";
import {
  confirmBrowserAuthorization,
  confirmPublication,
  getBrowserChallengeScreenshot,
  getPublicationAttempt,
  listPublicationAttempts,
  recordManualResult,
  syncPublicationAttempt,
} from "../publication-lifecycle.js";
import { publicationManagement } from "../publication-management.js";
import { dismissTask, getPublicationTask, listPublicationTasks, retryUpload } from "../publication-tasks.js";
import type { PublishingAdapters } from "../publishing-browser.js";
import { getDraft, saveDraftRevision } from "../publishing-drafts.js";
import { recordPublishingOperation } from "../publishing-operation-log.js";
import type { StoreServiceClient } from "../store-service-client.js";
import { PublishingRequestError, readTargetStoreRules } from "../target-store.js";
import { asObject, readJsonBody, requireIdempotencyKey } from "./helpers.js";

export interface PublishingPublicationRouteDeps {
  database: SchemaDatabase;
  dataDir: string;
  adapters: PublishingAdapters;
  storePort?: StoreServiceClient;
  now: () => Date;
}

async function refreshDraftRules(deps: PublishingPublicationRouteDeps, draftId: string): Promise<void> {
  const before = (await getDraft(deps.database, draftId)) as {
    storeId: string;
    categoryId: string;
    revision: { ruleVersionId: string; content: unknown };
  };
  const latest = await readTargetStoreRules(
    deps.database,
    deps.dataDir,
    deps.adapters,
    before.storeId,
    before.categoryId,
    deps.now(),
    deps.storePort ? { storeService: deps.storePort } : {},
  );
  if (latest.ruleVersionId === before.revision.ruleVersionId) return;
  await saveDraftRevision(deps.database, draftId, before.revision.content, deps.now());
}

async function confirmOne(deps: PublishingPublicationRouteDeps, item: unknown) {
  const input = asObject(item);
  if (typeof input.draftId !== "string" || typeof input.idempotencyKey !== "string") {
    return { ok: false, code: "invalid_request" };
  }
  try {
    await refreshDraftRules(deps, input.draftId);
    return {
      ok: true,
      ...(await confirmPublication(
        deps.database,
        input.draftId,
        input.idempotencyKey,
        { confirmed: true },
        deps.now(),
      )),
    };
  } catch (error) {
    if (!(error instanceof PublishingRequestError)) throw error;
    return { ok: false, draftId: input.draftId, code: error.code, detail: error.message };
  }
}

export function createPublishingPublicationRoutes(deps: PublishingPublicationRouteDeps) {
  const handleTaskCommand = async (
    attemptId: string,
    command: "pause" | "resume" | "cancel" | "retry-upload" | "dismiss",
  ) => {
    const apply = {
      "retry-upload": retryUpload,
      dismiss: dismissTask,
      pause: pausePublicationTask,
      resume: resumePublicationTask,
      cancel: cancelPublicationTask,
    }[command];
    await apply(deps.database, attemptId, deps.now());
    return await getPublicationTask(deps.database, attemptId);
  };

  return new Hono()
    .get("/publication-tasks", async (c) => {
      const view = c.req.query("view") ?? "";
      if (["products", "records"].includes(view)) {
        const searchParams = new URL(c.req.url, "http://api.local").searchParams;
        return c.json(await publicationManagement(deps.database, searchParams, deps.now()), 200);
      }
      const parseQueryIds = (key: string) => [
        ...new Set(
          (c.req.queries(key) ?? [])
            .flatMap((value) => value.split(","))
            .map((value) => value.trim())
            .filter(Boolean),
        ),
      ].slice(0, 200);
      const draftIds = parseQueryIds("draftId");
      const attemptIds = parseQueryIds("attemptId");
      return c.json(
        {
          items: await listPublicationTasks(deps.database, {
            limit: Number(c.req.query("limit") ?? "200"),
            includePublished: c.req.query("includePublished") === "1",
            compact: c.req.query("compact") === "1",
            ...(draftIds.length ? { draftIds } : {}),
            ...(attemptIds.length ? { attemptIds } : {}),
            latestPerStore: c.req.query("latestPerStore") === "1",
          }),
        },
        200,
      );
    })
    .get("/publication-tasks/:attemptId", async (c) => {
      const attemptId = decodeURIComponent(c.req.param("attemptId"));
      return c.json(await getPublicationTask(deps.database, attemptId), 200);
    })
    .post("/publication-tasks/:attemptId/pause", async (c) => {
      return c.json(await handleTaskCommand(decodeURIComponent(c.req.param("attemptId")), "pause"), 200);
    })
    .post("/publication-tasks/:attemptId/resume", async (c) => {
      return c.json(await handleTaskCommand(decodeURIComponent(c.req.param("attemptId")), "resume"), 200);
    })
    .post("/publication-tasks/:attemptId/cancel", async (c) => {
      return c.json(await handleTaskCommand(decodeURIComponent(c.req.param("attemptId")), "cancel"), 200);
    })
    .post("/publication-tasks/:attemptId/retry-upload", async (c) => {
      return c.json(
        await handleTaskCommand(decodeURIComponent(c.req.param("attemptId")), "retry-upload"),
        200,
      );
    })
    .post("/publication-tasks/:attemptId/dismiss", async (c) => {
      return c.json(await handleTaskCommand(decodeURIComponent(c.req.param("attemptId")), "dismiss"), 200);
    })
    .get("/publication-history/blocks", async (c) => {
      const ids = [...new Set(c.req.queries("draftId") ?? [])];
      if (!ids.length || ids.length > 100) {
        throw new PublishingRequestError("invalid_request", "Provide 1 to 100 drafts.", 400);
      }
      return c.json({ items: await listPublicationBlocks(deps.database, ids) }, 200);
    })
    .get("/publication-history/eligibility", async (c) => {
      const storeIds = c.req.queries("storeId") ?? [];
      const productCode = c.req.query("productCode");
      const platform = c.req.query("platform");
      if (!storeIds.length || storeIds.length > 100 || !productCode || !platform) {
        throw new PublishingRequestError(
          "invalid_request",
          "Provide a product code, a platform and between one and 100 stores.",
          400,
        );
      }
      return c.json(
        {
          productCode,
          items: await evaluateStorePublicationEligibility(deps.database, {
            productCode,
            platform,
            storeIds,
          }),
        },
        200,
      );
    })
    .get("/publication-history", async (c) => {
      return c.json(
        await listPublicationHistory(deps.database, {
          platform: c.req.query("platform") ?? null,
          storeId: c.req.query("storeId") ?? null,
          productCode: c.req.query("productCode") ?? null,
          result: c.req.query("result") ?? null,
          page: Number(c.req.query("page") ?? "1"),
          pageSize: Number(c.req.query("pageSize") ?? "20"),
        }),
        200,
      );
    })
    .delete("/publication-history/:historyId", async (c) => {
      const historyId = decodeURIComponent(c.req.param("historyId"));
      return c.json(
        await removePublicationHistory(
          deps.database,
          historyId,
          deps.now(),
          c.req.query("scope") ?? "record",
        ),
        200,
      );
    })
    .get("/publication-attempts", async (c) => {
      return c.json(
        {
          items: await listPublicationAttempts(deps.database, {
            storeId: c.req.query("storeId") ?? null,
            status: c.req.query("status") ?? null,
            limit: Number(c.req.query("limit") ?? "100"),
          }),
        },
        200,
      );
    })
    .post("/publication-attempts/bulk", async (c) => {
      const body = asObject(await readJsonBody(c));
      if (!Array.isArray(body.items) || !body.items.length || body.items.length > 1_000) {
        throw new PublishingRequestError("invalid_request", "Provide publication confirmations.", 400);
      }
      const results = [];
      for (const item of body.items) {
        results.push(await confirmOne(deps, item));
      }
      return c.json({ items: results }, 200);
    })
    .post("/drafts/:draftId/confirm", async (c) => {
      const idempotencyKey = requireIdempotencyKey(c);
      const draftId = decodeURIComponent(c.req.param("draftId"));
      await refreshDraftRules(deps, draftId);
      const result = await confirmPublication(
        deps.database,
        draftId,
        idempotencyKey,
        await readJsonBody(c),
        deps.now(),
      );
      await recordPublishingOperation(
        deps.database,
        "publication_confirmed",
        "publication_attempt",
        result.attemptId,
        { draftId, idempotent: result.idempotent },
        deps.now(),
      );
      return c.json(result, result.idempotent ? 200 : 202);
    })
    .get("/publication-attempts/:attemptId", async (c) => {
      return c.json(
        await getPublicationAttempt(deps.database, decodeURIComponent(c.req.param("attemptId"))),
        200,
      );
    })
    .post("/publication-attempts/:attemptId/manual-result", async (c) => {
      const attemptId = decodeURIComponent(c.req.param("attemptId"));
      const result = await recordManualResult(
        deps.database,
        attemptId,
        await readJsonBody(c),
        deps.now(),
      );
      await recordPublishingOperation(
        deps.database,
        "manual_result_recorded",
        "publication_attempt",
        attemptId,
        { status: String((result as { status?: unknown }).status ?? "unknown") },
        deps.now(),
      );
      return c.json(result, 200);
    })
    .post("/publication-attempts/:attemptId/sync", async (c) => {
      const attemptId = decodeURIComponent(c.req.param("attemptId"));
      const result = await syncPublicationAttempt(
        deps.database,
        deps.dataDir,
        deps.adapters,
        attemptId,
        deps.now(),
        deps.storePort?.observeFirstListing,
      );
      if (!("reconciliation" in result && result.reconciliation === "quote")) {
        await recordPublishingOperation(
          deps.database,
          "publication_status_synced",
          "publication_attempt",
          attemptId,
          {
            status:
              "reconciliation" in result && result.reconciliation === "not_found"
                ? "not_found"
                : String((result as { status?: unknown }).status ?? "not_found"),
          },
          deps.now(),
        );
      }
      return c.json(result, 200);
    })
    .post("/publication-attempts/:attemptId/browser-authorization", async (c) => {
      const attemptId = decodeURIComponent(c.req.param("attemptId"));
      const result = await confirmBrowserAuthorization(
        deps.database,
        deps.dataDir,
        deps.adapters,
        attemptId,
        await readJsonBody(c),
        deps.now(),
      );
      await recordPublishingOperation(
        deps.database,
        "browser_upload_authorized",
        "publication_attempt",
        attemptId,
        {},
        deps.now(),
      );
      return c.json(result, 200);
    })
    .get("/publication-attempts/:attemptId/browser-authorization-screenshot", async (c) => {
      const attemptId = decodeURIComponent(c.req.param("attemptId"));
      const screenshot = await getBrowserChallengeScreenshot(deps.database, attemptId);
      if (!screenshot) {
        return c.text("Not found", 404);
      }
      return new Response(new Uint8Array(screenshot.body), {
        status: 200,
        headers: {
          "content-type": screenshot.mimeType,
          "cache-control": "no-store",
        },
      });
    });
}
