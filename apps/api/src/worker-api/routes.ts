import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import {
  jobClaimRequestSchema,
  jobCompleteRequestSchema,
  jobFailRequestSchema,
  jobProgressRequestSchema,
  publicationSteps,
  workerHeartbeatRequestSchema,
} from "@commerce/contracts";
import type { DatabaseContext } from "../db/pool.js";
import {
  claimNextJob,
  completeJob,
  failJob,
  heartbeatWorker,
  reportJobProgress,
} from "../jobs/queue.js";
import type { MediaStorage } from "../media/storage.js";
import { AppError } from "../middleware/errors.js";
import { join } from "node:path";
import type { SchemaDatabase } from "../db/schema-db.js";
import {
  CollectionValidationError,
  persistCollectedProduct,
  readCollectedResource,
} from "../modules/collection/collected-product-store.js";
import type { PackageParameters } from "../modules/collection/package-parameters.js";
import type { StandardCategoryId } from "../modules/collection/standard-categories.js";
import { getCollectionBatch } from "../modules/collection/store.js";
import type {
  CapturedMediaCandidate,
  CapturedProduct,
  CapturedVideoCandidate,
} from "../modules/collection/types.js";
import { buildInboundWorkbookBytes } from "../modules/logistics/inbound-excel.js";
import {
  createMiaoshouOpenApiClient,
  createMiaoshouOpenApiConfigFromEnv,
  resolveMiaoshouSourceMode,
  type MiaoshouOpenApiConfig,
} from "../modules/logistics/miaoshou-openapi.js";
import {
  clearSyncRunItems,
  createInboundExport,
  createRunningExportBindRun,
  finishBindRun,
  getInboundExport,
  getInboundExportByRun,
  getInboundExportContent,
  getLogisticsSettings,
  getSyncRun,
  linkOrder,
  listAllInboundExportsWithPath,
  listExportedOrderNos,
  listExportOrderPurchaseNos,
  listHistoricalBindColorPairs,
  listOrderLinks,
  markConnection as markLogisticsConnection,
  markInboundExportStatus,
  recordBindResults,
  recordSyncItem,
  startBindRun,
  startRefreshRun,
  startSyncRun,
  updateInboundExportContent,
  updateInboundExportRows,
  updateSyncNode,
} from "../modules/logistics/store.js";
import {
  logisticsNodeKeys,
  type LogisticsInboundExport,
  type LogisticsInboundExportRow,
  type LogisticsNodeKey,
  type ProcurementLogistics,
  type ProcurementLogisticsTarget,
  type ShopmellBindItemResult,
  type ShopmellWaybillUpdateInput,
  type ShopmellWaybillUpdateResult,
} from "../modules/logistics/types.js";
import type { CollectionServiceConnection } from "../modules/publishing/collection-service-import.js";
import { batchPublishPlatformDrafts } from "../modules/publishing/platform-draft-batch.js";
import {
  getPublicationAttempt,
  nextPublicationStep,
  processPublicationBatch,
} from "../modules/publishing/publication-lifecycle.js";
import type { PublishingAdapters } from "../modules/publishing/publishing-browser.js";
import { recordPublishingOperation } from "../modules/publishing/publishing-operation-log.js";
import type { SelectionServiceConnection } from "../modules/publishing/selection-service-client.js";
import type { StoreServiceClient } from "../modules/publishing/store-service-client.js";
import { PublishingRequestError } from "../modules/publishing/target-store.js";
import { SelectionRequestError } from "../modules/selection/errors.js";
import type {
  SelectionCollectionPort,
  SelectionStorePort,
  SettlementFeedbackPort,
} from "../modules/selection/ports.js";
import { createRadarRoutes } from "../modules/selection/routes/radar.js";
import {
  getBrowserHeadless,
  getStoreBrowserBinding,
  getStoreOpenApiCredentials,
} from "../modules/store/stores.js";
import {
  dispatchWorkerJobCompletion,
  dispatchWorkerJobFailure,
  type WorkerDomainDatabases,
} from "./result-handlers.js";

const standardCategoryIdSchema = z.enum([
  "women-shoes",
  "women-shoes.pumps",
  "women-shoes.sandals",
  "women-shoes.slippers",
  "women-shoes.flats",
  "women-shoes.loafers",
  "women-shoes.boots",
  "women-shoes.sneakers",
  "women-apparel",
  "women-apparel.dresses",
  "women-apparel.tops",
  "women-apparel.blouses",
  "women-apparel.hoodies",
  "women-apparel.sweaters",
  "women-apparel.jackets",
  "women-apparel.coats",
  "women-apparel.suits",
  "women-apparel.pants",
  "women-apparel.jeans",
  "women-apparel.shorts",
  "women-apparel.skirts",
  "women-apparel.jumpsuits",
  "women-apparel.loungewear",
  "women-apparel.swimwear",
]);

const packageParametersSchema = z.object({
  weightGrams: z.number().finite().positive().optional(),
  dimensionsCm: z
    .object({
      length: z.number().finite().positive(),
      width: z.number().finite().positive(),
      height: z.number().finite().positive(),
    })
    .optional(),
  volumeCubicCm: z.number().finite().positive().optional(),
});

const workerSubmitCollectedProductSchema = z.object({
  itemId: z.string().min(1).optional(),
  platform: z.enum(["1688", "shein", "aliexpress"]),
  submittedUrl: z.string().min(1),
  parserVersion: z.string().min(1),
  replaceSourceProductId: z.string().min(1).optional(),
  product: z.object({
    productId: z.string().min(1),
    canonicalUrl: z.string().min(1),
    title: z.object({
      language: z.string().min(1),
      text: z.string(),
    }),
    sourceCategory: z
      .object({
        id: z.string().nullable().optional(),
        name: z.string(),
        path: z.array(z.string()),
      })
      .optional(),
    standardCategoryId: standardCategoryIdSchema.optional(),
    attributes: z.array(
      z.object({
        attributeId: z.string().nullable().optional(),
        name: z.string(),
        valueId: z.string().nullable().optional(),
        value: z.string(),
      }),
    ),
    variants: z.object({
      axes: z.array(
        z.object({
          code: z.string().min(1),
          name: z.string().optional(),
          values: z.array(
            z.object({
              valueId: z.string().min(1),
              label: z.string(),
            }),
          ),
        }),
      ),
      skus: z.array(
        z.object({
          sourceSkuId: z.string().min(1),
          enabled: z.boolean(),
          selections: z.array(
            z.object({
              axisCode: z.string().min(1),
              valueId: z.string().min(1),
            }),
          ),
          package: packageParametersSchema.optional(),
          mediaCandidateIndexes: z.array(z.number().int().nonnegative()).optional(),
        }),
      ),
    }),
    priceCandidates: z.array(
      z.object({
        amount: z.string().min(1),
        currency: z.string().min(1),
        executable: z.boolean(),
        discounted: z.boolean().optional(),
      }),
    ),
    package: packageParametersSchema.optional(),
    mediaCandidates: z.array(
      z.object({
        url: z.string().min(1),
        role: z.enum(["main", "gallery", "detail", "sku"]),
        width: z.number().int().nonnegative(),
        height: z.number().int().nonnegative(),
        mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
        mediaId: z.string().min(1),
        logicalId: z.string().optional(),
        skcId: z.string().optional(),
      }),
    ),
    videoCandidates: z
      .array(
        z.object({
          url: z.string().min(1),
          mimeType: z.enum(["video/mp4", "video/webm"]),
          mediaId: z.string().min(1),
          skcId: z.string().optional(),
        }),
      )
      .optional(),
    rawEvidenceMediaId: z.string().min(1),
    rawEvidenceKind: z.enum(["html", "json", "network-response"]).optional(),
    rawEvidenceMimeType: z.string().optional(),
    rawEvidenceExtension: z.string().optional(),
  }),
});

function toPackageParameters(
  raw: z.infer<typeof packageParametersSchema> | undefined,
): PackageParameters | undefined {
  if (!raw) return undefined;
  const result: PackageParameters = {
    ...(raw.weightGrams !== undefined ? { weightGrams: raw.weightGrams } : {}),
    ...(raw.dimensionsCm !== undefined ? { dimensionsCm: raw.dimensionsCm } : {}),
    ...(raw.volumeCubicCm !== undefined ? { volumeCubicCm: raw.volumeCubicCm } : {}),
  };
  return Object.keys(result).length > 0 ? result : undefined;
}

const workerPublishingBatchPrepareSchema = z.object({
  idempotencyKey: z.string().min(1),
  body: z.unknown(),
});

const workerPublishingStepResultSchema = z.object({
  step: z.enum(publicationSteps),
  status: z.enum([
    "succeeded",
    "failed",
    "paused_auth",
    "platform_processing",
    "published",
    "rejected",
  ]),
  platformProductId: z.string().optional(),
  reason: z.string().optional(),
  evidence: z.record(z.string(), z.unknown()).default({}),
  binding: z
    .object({
      externalStoreId: z.string().min(1),
      platformStoreId: z.string().min(1),
      targetId: z.string().min(1),
      revisionId: z.string().min(1),
      productCode: z.string(),
    })
    .optional(),
});

export interface WorkerRoutesOptions extends WorkerDomainDatabases {
  mediaDir?: string;
  selectionDb?: SchemaDatabase;
  selectionCollectionPort?: SelectionCollectionPort;
  selectionStorePort?: SelectionStorePort;
  selectionSettlementFeedbackPort?: SettlementFeedbackPort;
  logisticsExportDir?: string;
  miaoshouOpenApiConfig?: MiaoshouOpenApiConfig;
  publishingDataDir?: string;
  publishingAdapters?: PublishingAdapters;
  publishingCollectionPort?: CollectionServiceConnection;
  publishingSelectionPort?: SelectionServiceConnection;
  publishingStorePort?: StoreServiceClient;
  now?: () => Date;
}

const workerRadarExecuteSchema = z.object({
  method: z.literal("POST").default("POST"),
  path: z.string().min(1),
  body: z.record(z.string(), z.unknown()).default({}),
});

const LOGISTICS_EXCLUDED_ORDER = "GSU19543U000BW8";
const SHOPMELL_RETRYABLE_STATUSES = new Set([
  "pending",
  "failed",
  "needs_login",
  "not_editable",
  "ambiguous",
]);

const logisticsNodeKeySchema = z.enum(logisticsNodeKeys);
const logisticsNodeStatusSchema = z.enum(["pending", "running", "completed", "failed", "skipped"]);

const procurementLogisticsSchema = z.object({
  orderNo: z.string().min(1),
  purchaseNos: z.array(z.string()),
  quantity: z.number().int().positive(),
  carrier: z.string(),
  tracking: z.string(),
});

const workerLogisticsSyncPrepareSchema = z.object({
  startFromNodeKey: logisticsNodeKeySchema.optional(),
});

const workerLogisticsSyncNodeSchema = z.object({
  nodeKey: logisticsNodeKeySchema,
  status: logisticsNodeStatusSchema,
  processedCount: z.number().int().nonnegative().optional(),
  totalCount: z.number().int().nonnegative().optional(),
  summary: z.string().nullable().optional(),
  data: z.record(z.string(), z.unknown()).nullable().optional(),
  errorDetail: z.string().nullable().optional(),
  skipRemaining: z.array(logisticsNodeKeySchema).optional(),
  skipSummary: z.string().optional(),
  exportImportStatus: z
    .object({
      exportId: z.string().min(1),
      status: z.enum(["generated", "importing", "imported", "import_failed"]),
      detail: z.string().nullable().optional(),
    })
    .optional(),
  bindResults: z
    .object({
      exportId: z.string().min(1),
      items: z.array(
        z.object({
          orderNo: z.string(),
          orderSku: z.string(),
          spu: z.string().optional(),
          matchedSku0: z.string().optional(),
          matchedSpsku: z.string().optional(),
          status: z.enum(["bound", "already_bound", "failed", "skipped"]),
          detail: z.string(),
        }),
      ),
      status: z.enum(["completed", "completed_with_errors", "needs_login", "failed"]).optional(),
      fulfillSummary: z.string().optional(),
    })
    .optional(),
});

const workerLogisticsIngestMiaoshouSchema = z.object({
  records: z.array(procurementLogisticsSchema).optional(),
});

const workerLogisticsRefreshPrepareSchema = z.object({
  freshRecords: z.array(procurementLogisticsSchema).optional(),
});

const workerLogisticsApplyWaybillsSchema = z.object({
  results: z
    .array(
      z.object({
        orderNo: z.string().min(1),
        status: z.enum(["synced", "ambiguous", "needs_login", "failed"]),
        planNo: z.string().optional(),
        detail: z.string().optional(),
      }),
    )
    .optional(),
  failure: z
    .object({
      orderNos: z.array(z.string()),
      status: z.enum(["needs_login", "failed"]),
      detail: z.string(),
    })
    .optional(),
});

function hasLogisticsUpgrade(
  current: Pick<LogisticsInboundExportRow, "carrier" | "tracking">,
  fresh: ProcurementLogistics | undefined,
): boolean {
  if (!fresh) return false;
  const freshCarrier = fresh.carrier.trim();
  const freshTracking = fresh.tracking.trim();
  if (!freshCarrier || !freshTracking) return false;
  if (freshCarrier === "xxx") return false;
  return freshCarrier !== current.carrier.trim() || freshTracking !== current.tracking.trim();
}

function resolvePurchaseOrderNo(
  row: LogisticsInboundExportRow,
  storedPurchaseNos: Map<string, string>,
  fresh?: ProcurementLogistics,
): string | undefined {
  const fromRow = row.purchaseOrderNo?.trim();
  if (fromRow) return fromRow;
  const fromStore = storedPurchaseNos.get(row.orderNo)?.trim();
  if (fromStore) return fromStore;
  const fromFresh = fresh?.purchaseNos[0]?.trim();
  if (fromFresh) return fromFresh;
  if (row.carrier.trim() === "xxx" && /^\d{12,}$/.test(row.tracking.trim())) {
    return row.tracking.trim();
  }
  return undefined;
}

function collectUniqueSiblingPlans(
  rows: LogisticsInboundExportRow[],
  storedPurchaseNos: Map<string, string>,
  existingLinks: Map<string, { orderNo: string; purchaseOrderNo: string; planNo: string }>,
): Map<string, string> {
  const candidates = new Map<string, Set<string>>();
  for (const row of rows) {
    const po = resolvePurchaseOrderNo(row, storedPurchaseNos);
    const planNo = row.shopmellPlanNo ?? existingLinks.get(row.orderNo)?.planNo;
    if (!po || !planNo) continue;
    const set = candidates.get(po) ?? new Set<string>();
    set.add(planNo);
    candidates.set(po, set);
  }
  const unique = new Map<string, string>();
  for (const [po, plans] of candidates.entries()) {
    if (plans.size === 1) {
      unique.set(po, [...plans][0]!);
    }
  }
  return unique;
}

export function createWorkerRoutes(
  dbCtx: DatabaseContext,
  mediaStorage: MediaStorage,
  options: WorkerRoutesOptions = {},
) {
  const now = options.now ?? (() => new Date());

  return new Hono()
    .post("/heartbeat", zValidator("json", workerHeartbeatRequestSchema), async (c) => {
      const body = c.req.valid("json");
      const worker = await heartbeatWorker(dbCtx.db, body, now());
      const runtimeConfig = options.storeDb
        ? { headless: await getBrowserHeadless(options.storeDb) }
        : undefined;
      return c.json({ worker, ...(runtimeConfig ? { runtimeConfig } : {}) }, 200);
    })
    .post("/jobs/claim", zValidator("json", jobClaimRequestSchema), async (c) => {
      const body = c.req.valid("json");
      const job = await claimNextJob(dbCtx.pool, body, now());
      const runtimeConfig = options.storeDb
        ? { headless: await getBrowserHeadless(options.storeDb) }
        : undefined;
      return c.json({ job, ...(runtimeConfig ? { runtimeConfig } : {}) }, 200);
    })
    .post(
      "/jobs/:jobId/progress",
      zValidator("json", jobProgressRequestSchema),
      async (c) => {
        const jobId = c.req.param("jobId");
        const body = c.req.valid("json");
        const job = await reportJobProgress(dbCtx.db, jobId, body, now());
        return c.json({ job }, 200);
      },
    )
    .post(
      "/jobs/:jobId/complete",
      zValidator("json", jobCompleteRequestSchema),
      async (c) => {
        const jobId = c.req.param("jobId");
        const body = c.req.valid("json");
        const timestamp = now();
        const job = await completeJob(dbCtx.db, jobId, body, timestamp);
        const domainSync = await dispatchWorkerJobCompletion(
          options,
          job,
          body.result,
          timestamp,
        );
        return c.json({ job, domainSync }, 200);
      },
    )
    .post("/jobs/:jobId/fail", zValidator("json", jobFailRequestSchema), async (c) => {
      const jobId = c.req.param("jobId");
      const body = c.req.valid("json");
      const timestamp = now();
      const job = await failJob(dbCtx.db, jobId, body, timestamp);
      const domainSync = await dispatchWorkerJobFailure(
        options,
        job,
        body.errorCode,
        body.errorDetail,
        timestamp,
      );
      return c.json({ job, domainSync }, 200);
    })
    .get("/collection/batches/:batchId", async (c) => {
      if (!options.collectionDb) {
        throw new AppError({
          status: 503,
          code: "collection_db_unavailable",
          title: "Collection database unavailable",
          detail: "Collection schema context is not attached to worker routes.",
        });
      }
      const batch = await getCollectionBatch(options.collectionDb, c.req.param("batchId"));
      if (!batch) {
        throw new AppError({
          status: 404,
          code: "batch_not_found",
          title: "Collection batch not found",
          detail: `Collection batch ${c.req.param("batchId")} does not exist.`,
        });
      }
      return c.json({ batch }, 200);
    })
    .post(
      "/collection/products",
      zValidator("json", workerSubmitCollectedProductSchema),
      async (c) => {
        if (!options.collectionDb || !options.mediaDir) {
          throw new AppError({
            status: 503,
            code: "collection_db_unavailable",
            title: "Collection database unavailable",
            detail: "Collection schema context or media directory is not attached to worker routes.",
          });
        }
        const body = c.req.valid("json");
        const readRequiredMedia = async (mediaId: string): Promise<Uint8Array> => {
          const media = await mediaStorage.readMedia(mediaId);
          if (!media) {
            throw new AppError({
              status: 400,
              code: "media_not_found",
              title: "Uploaded media not found",
              detail: `Media ${mediaId} does not exist in platform storage.`,
            });
          }
          return new Uint8Array(media.bytes);
        };

        const mediaCandidates: CapturedMediaCandidate[] = [];
        for (const candidate of body.product.mediaCandidates) {
          const bytes = await readRequiredMedia(candidate.mediaId);
          mediaCandidates.push({
            url: candidate.url,
            role: candidate.role,
            width: candidate.width,
            height: candidate.height,
            mimeType: candidate.mimeType,
            body: bytes,
            ...(candidate.logicalId !== undefined ? { logicalId: candidate.logicalId } : {}),
            ...(candidate.skcId !== undefined ? { skcId: candidate.skcId } : {}),
          });
        }

        const videoCandidates: CapturedVideoCandidate[] = [];
        for (const video of body.product.videoCandidates ?? []) {
          const bytes = await readRequiredMedia(video.mediaId);
          videoCandidates.push({
            url: video.url,
            mimeType: video.mimeType,
            body: bytes,
            ...(video.skcId !== undefined ? { skcId: video.skcId } : {}),
          });
        }

        const rawEvidence = await readRequiredMedia(body.product.rawEvidenceMediaId);
        const productPackage = toPackageParameters(body.product.package);

        const captured: CapturedProduct = {
          productId: body.product.productId,
          canonicalUrl: body.product.canonicalUrl,
          title: body.product.title,
          ...(body.product.sourceCategory
            ? {
                sourceCategory: {
                  ...(body.product.sourceCategory.id !== undefined
                    ? { id: body.product.sourceCategory.id }
                    : {}),
                  name: body.product.sourceCategory.name,
                  path: body.product.sourceCategory.path,
                },
              }
            : {}),
          ...(body.product.standardCategoryId !== undefined
            ? { standardCategoryId: body.product.standardCategoryId as StandardCategoryId }
            : {}),
          attributes: body.product.attributes.map((attr) => ({
            ...(attr.attributeId !== undefined ? { attributeId: attr.attributeId } : {}),
            name: attr.name,
            ...(attr.valueId !== undefined ? { valueId: attr.valueId } : {}),
            value: attr.value,
          })),
          variants: {
            axes: body.product.variants.axes.map((axis) => ({
              code: axis.code,
              ...(axis.name !== undefined ? { name: axis.name } : {}),
              values: axis.values,
            })),
            skus: body.product.variants.skus.map((sku) => {
              const skuPackage = toPackageParameters(sku.package);
              return {
                sourceSkuId: sku.sourceSkuId,
                enabled: sku.enabled,
                selections: sku.selections,
                ...(skuPackage ? { package: skuPackage } : {}),
                ...(sku.mediaCandidateIndexes !== undefined
                  ? { mediaCandidateIndexes: sku.mediaCandidateIndexes }
                  : {}),
              };
            }),
          },
          priceCandidates: body.product.priceCandidates.map((offer) => ({
            amount: offer.amount,
            currency: offer.currency,
            executable: offer.executable,
            ...(offer.discounted !== undefined ? { discounted: offer.discounted } : {}),
          })),
          ...(productPackage ? { package: productPackage } : {}),
          mediaCandidates,
          ...(videoCandidates.length > 0 ? { videoCandidates } : {}),
          rawEvidence,
          ...(body.product.rawEvidenceKind !== undefined
            ? { rawEvidenceKind: body.product.rawEvidenceKind }
            : {}),
          ...(body.product.rawEvidenceMimeType !== undefined
            ? { rawEvidenceMimeType: body.product.rawEvidenceMimeType }
            : {}),
          ...(body.product.rawEvidenceExtension !== undefined
            ? { rawEvidenceExtension: body.product.rawEvidenceExtension }
            : {}),
        };

        const timestamp = now();
        let saved: { sourceProductId: string; duplicate: boolean };
        try {
          saved = await persistCollectedProduct(options.collectionDb, options.mediaDir, {
            ...(body.itemId !== undefined ? { itemId: body.itemId } : {}),
            platform: body.platform,
            submittedUrl: body.submittedUrl,
            parserVersion: body.parserVersion,
            ...(body.replaceSourceProductId !== undefined
              ? { replaceSourceProductId: body.replaceSourceProductId }
              : {}),
            captured,
            now: timestamp,
          });
        } catch (error) {
          if (error instanceof CollectionValidationError) {
            throw new AppError({
              status: 422,
              code: error.code,
              title: "Collected product validation failed",
              detail: error.message,
            });
          }
          throw error;
        }

        if (body.itemId && saved.duplicate) {
          await options.collectionDb.execute(
            `
              UPDATE collection_items
              SET platform_product_id = $1,
                canonical_url = $2,
                status = 'duplicate',
                source_product_id = $3,
                error_code = NULL,
                error_detail = NULL,
                updated_at = $4
              WHERE item_id = $5
            `,
            [
              captured.productId,
              captured.canonicalUrl,
              saved.sourceProductId,
              timestamp.toISOString(),
              body.itemId,
            ],
          );
        }

        return c.json(saved, 200);
      },
    )
    .get("/logistics/inbound-exports/:exportId", async (c) => {
      if (!options.logisticsDb) {
        throw new AppError({
          status: 503,
          code: "logistics_db_unavailable",
          title: "Logistics database unavailable",
          detail: "Logistics schema context is not attached to worker routes.",
        });
      }
      const record = await getInboundExportContent(options.logisticsDb, c.req.param("exportId"));
      if (!record) {
        throw new AppError({
          status: 404,
          code: "inbound_export_not_found",
          title: "Inbound export not found",
          detail: `Inbound export ${c.req.param("exportId")} does not exist.`,
        });
      }
      const bytes = record.fileContent ?? buildInboundWorkbookBytes(record.rows);
      const settings = await getLogisticsSettings(options.logisticsDb);
      return c.json(
        {
          export: {
            exportId: record.exportId,
            runId: record.runId,
            fileName: record.fileName,
            rowCount: record.rowCount,
            rows: record.rows,
            importStatus: record.importStatus,
            importDetail: record.importDetail,
            createdAt: record.createdAt,
            importedAt: record.importedAt,
            logisticsRefreshedAt: record.logisticsRefreshedAt,
          },
          fileContentBase64: Buffer.from(bytes).toString("base64"),
          settings,
        },
        200,
      );
    })
    .get("/logistics/bind-context", async (c) => {
      if (!options.logisticsDb) {
        throw new AppError({
          status: 503,
          code: "logistics_db_unavailable",
          title: "Logistics database unavailable",
          detail: "Logistics schema context is not attached to worker routes.",
        });
      }
      const bindId = c.req.query("bindId");
      if (bindId) {
        await startBindRun(options.logisticsDb, bindId, now());
      }
      const [settings, historicalColorPairs] = await Promise.all([
        getLogisticsSettings(options.logisticsDb),
        listHistoricalBindColorPairs(options.logisticsDb),
      ]);
      return c.json({ settings, historicalColorPairs }, 200);
    })
    .get("/logistics/product-creation/:spu", async (c) => {
      if (!options.collectionDb) {
        throw new AppError({
          status: 503,
          code: "collection_db_unavailable",
          title: "Collection database unavailable",
          detail: "Collection schema context is not attached to worker routes.",
        });
      }
      const spu = c.req.param("spu").trim();
      let selection: {
        selectionId: string;
        productCode: string;
        sourceProductId: string | null;
        pricingQuoteUsd: number | null;
        supplierProductUrl: string;
        weightKg: number;
      } | null = null;

      if (options.selectionDb) {
        const selRow = await options.selectionDb.queryOne<{
          selectionId: string;
          productCode: string;
          sourceProductId: string | null;
          pricingQuoteUsd: number | null;
          supplierProductUrl: string;
          weightKg: number;
        }>(
          `
            SELECT selection_id AS "selectionId",
              product_code AS "productCode",
              source_product_id AS "sourceProductId",
              pricing_quote_usd AS "pricingQuoteUsd",
              supplier_product_url AS "supplierProductUrl",
              weight_kg AS "weightKg"
            FROM product_selections
            WHERE LOWER(product_code) = LOWER($1)
               OR LOWER(COALESCE(source_product_id, '')) = LOWER($1)
               OR LOWER(supplier_product_url) LIKE LOWER($2)
            ORDER BY updated_at DESC
            LIMIT 1
          `,
          [spu, `%${spu}%`],
        );
        if (selRow) selection = selRow;
      }

      const sourceProductIdCandidate = selection?.sourceProductId ?? spu;
      const productRow = await options.collectionDb.queryOne<{
        sourceProductId: string;
        archived: number;
        platform: string;
        platformProductId: string;
        canonicalUrl: string;
        titleText: string;
        purchasePriceJson: string | null;
        packageJson: string | null;
        variantAxesJson: string;
        skusJson: string;
      }>(
        `
          SELECT source_product_id AS "sourceProductId",
            archived,
            platform,
            platform_product_id AS "platformProductId",
            canonical_url AS "canonicalUrl",
            title_text AS "titleText",
            purchase_price_json AS "purchasePriceJson",
            package_json AS "packageJson",
            variant_axes_json AS "variantAxesJson",
            skus_json AS "skusJson"
          FROM source_products
          WHERE source_product_id = $1
             OR LOWER(platform_product_id) = LOWER($2)
             OR LOWER(title_text) LIKE LOWER($3)
          ORDER BY archived ASC, updated_at DESC
          LIMIT 1
        `,
        [sourceProductIdCandidate, spu, `%${spu}%`],
      );

      if (!productRow) {
        throw new AppError({
          status: 404,
          code: "product_creation_source_not_found",
          title: "Product creation source not found",
          detail: `No collected product found for SPU ${spu}.`,
        });
      }

      const parseJson = <T,>(raw: string | null, fallback: T): T => {
        if (!raw) return fallback;
        try {
          return JSON.parse(raw) as T;
        } catch {
          return fallback;
        }
      };

      const selectionCandidates: Array<{
        selectionId: string;
        decision: string;
        productCode: string;
        supplierProductUrl: string;
        supplierPriceCny: number;
        backupSupplierProductUrls: string[];
      }> = [];
      if (options.selectionDb) {
        const candidateRows = await options.selectionDb.query<{
          selectionId: string;
          decision: string;
          productCode: string;
          supplierProductUrl: string;
          supplierPriceCny: number;
          backupSupplierProductUrlsJson: string | null;
        }>(
          `
            SELECT selection_id AS "selectionId",
              decision,
              product_code AS "productCode",
              supplier_product_url AS "supplierProductUrl",
              supplier_price_cny AS "supplierPriceCny",
              backup_supplier_product_urls_json AS "backupSupplierProductUrlsJson"
            FROM product_selections
            WHERE decision = 'selected'
              AND LOWER(product_code) = LOWER($1)
            ORDER BY updated_at DESC
            LIMIT 201
          `,
          [productRow.platformProductId],
        );
        for (const row of candidateRows) {
          const parsedBackups = parseJson<unknown>(row.backupSupplierProductUrlsJson, []);
          const backupSupplierProductUrls = Array.isArray(parsedBackups)
            ? parsedBackups.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
            : [];
          selectionCandidates.push({
            selectionId: row.selectionId,
            decision: row.decision,
            productCode: row.productCode,
            supplierProductUrl: row.supplierProductUrl,
            supplierPriceCny: Number(row.supplierPriceCny),
            backupSupplierProductUrls,
          });
        }
      }

      const resources = await options.collectionDb.query<{
        resourceId: string;
        resourceRef: string;
        kind: string;
        role: string | null;
        mimeType: string;
        storagePath: string;
      }>(
        `
          SELECT resource_id AS "resourceId",
            resource_ref AS "resourceRef",
            kind,
            role,
            mime_type AS "mimeType",
            storage_path AS "storagePath"
          FROM collected_resources
          WHERE source_product_id = $1
          ORDER BY resource_id
        `,
        [productRow.sourceProductId],
      );

      const images: Array<{ resourceId: string; name: string; mimeType: string; base64: string }> = [];
      if (options.mediaDir) {
        for (const res of resources) {
          if (res.kind !== "image") continue;
          try {
            const bytes = readCollectedResource(options.mediaDir, res.storagePath);
            const ext = res.mimeType.includes("png")
              ? "png"
              : res.mimeType.includes("webp")
                ? "webp"
                : "jpg";
            images.push({
              resourceId: res.resourceId,
              name: `${res.resourceId}.${ext}`,
              mimeType: res.mimeType,
              base64: Buffer.from(bytes).toString("base64"),
            });
          } catch {
            // Skip unreadable image files so other images still upload.
          }
        }
      }

      const purchasePrice = parseJson<Record<string, unknown> | null>(
        productRow.purchasePriceJson,
        null,
      );
      const packageData = parseJson<Record<string, unknown> | undefined>(
        productRow.packageJson,
        undefined,
      );
      const axes = parseJson<Array<Record<string, unknown>>>(productRow.variantAxesJson, []);
      const skus = parseJson<Array<Record<string, unknown>>>(productRow.skusJson, []);

      return c.json(
        {
          offer: {
            sourceProductId: productRow.sourceProductId,
            archived: productRow.archived === 1,
            source: {
              platform: productRow.platform,
              productId: productRow.platformProductId,
              canonicalUrl: productRow.canonicalUrl,
            },
            title: { text: productRow.titleText },
            purchasePrice,
            ...(packageData ? { package: packageData } : {}),
            resources: resources.map((r) => ({
              resourceId: r.resourceId,
              resourceRef: r.resourceRef,
              kind: r.kind,
              role: r.role,
              mimeType: r.mimeType,
            })),
            variants: { axes, skus },
          },
          selection,
          selectionCandidates,
          images,
        },
        200,
      );
    })
    .post(
      "/logistics/sync-runs/:runId/prepare",
      zValidator("json", workerLogisticsSyncPrepareSchema),
      async (c) => {
        if (!options.logisticsDb) {
          throw new AppError({
            status: 503,
            code: "logistics_db_unavailable",
            title: "Logistics database unavailable",
            detail: "Logistics schema context is not attached to worker routes.",
          });
        }
        const runId = c.req.param("runId");
        const body = c.req.valid("json");
        const started = await startSyncRun(options.logisticsDb, runId, now());
        const [run, settings, historicalColorPairs] = await Promise.all([
          getSyncRun(options.logisticsDb, runId),
          getLogisticsSettings(options.logisticsDb),
          listHistoricalBindColorPairs(options.logisticsDb),
        ]);
        const openApiConfig = options.miaoshouOpenApiConfig ?? createMiaoshouOpenApiConfigFromEnv();
        const rawMode = resolveMiaoshouSourceMode();
        const miaoshouSourceMode =
          (rawMode === "openapi" || rawMode === "auto") && openApiConfig ? "openapi" : "browser";

        let existingExport: {
          exportId: string;
          fileName: string;
          rowCount: number;
          rows: LogisticsInboundExportRow[];
          fileContentBase64: string;
        } | undefined;
        if (body.startFromNodeKey && body.startFromNodeKey !== "collect_miaoshou") {
          const byRun = await getInboundExportByRun(options.logisticsDb, runId);
          if (byRun) {
            const full = await getInboundExportContent(options.logisticsDb, byRun.exportId);
            if (full) {
              const bytes = full.fileContent ?? buildInboundWorkbookBytes(full.rows);
              existingExport = {
                exportId: full.exportId,
                fileName: full.fileName,
                rowCount: full.rowCount,
                rows: full.rows,
                fileContentBase64: Buffer.from(bytes).toString("base64"),
              };
            }
          }
        }

        return c.json(
          {
            started,
            run: run ?? null,
            settings,
            historicalColorPairs,
            miaoshouSourceMode,
            ...(existingExport ? { existingExport } : {}),
          },
          200,
        );
      },
    )
    .post(
      "/logistics/sync-runs/:runId/node",
      zValidator("json", workerLogisticsSyncNodeSchema),
      async (c) => {
        if (!options.logisticsDb) {
          throw new AppError({
            status: 503,
            code: "logistics_db_unavailable",
            title: "Logistics database unavailable",
            detail: "Logistics schema context is not attached to worker routes.",
          });
        }
        const runId = c.req.param("runId");
        const body = c.req.valid("json");
        const timestamp = now();
        let nodeStatus = body.status;
        let nodeSummary = body.summary;
        let bindCounts: Awaited<ReturnType<typeof recordBindResults>> | undefined;
        if (body.bindResults) {
          const bindId = await createRunningExportBindRun(
            options.logisticsDb,
            body.bindResults.exportId,
            timestamp,
          );
          const mappedItems: ShopmellBindItemResult[] = body.bindResults.items.map((item) => ({
            orderNo: item.orderNo,
            orderSku: item.orderSku,
            ...(item.spu ? { spu: item.spu } : {}),
            ...(item.matchedSku0 ? { matchedSku0: item.matchedSku0 } : {}),
            ...(item.matchedSpsku ? { matchedSpsku: item.matchedSpsku } : {}),
            status: item.status,
            detail: item.detail,
          }));
          const counts = await recordBindResults(options.logisticsDb, bindId, mappedItems, timestamp);
          bindCounts = counts;
          await finishBindRun(
            options.logisticsDb,
            bindId,
            body.bindResults.status ?? (counts.failedCount > 0 ? "completed_with_errors" : "completed"),
            counts,
            timestamp,
            undefined,
            body.bindResults.fulfillSummary,
          );
          if (body.nodeKey === "bind_shopmell_products") {
            nodeStatus = counts.failedCount > 0 ? "failed" : "completed";
            nodeSummary = `已绑定 ${counts.boundCount}，原已绑定 ${counts.alreadyBoundCount}，失败 ${counts.failedCount}。`;
          }
        }
        await updateSyncNode(
          options.logisticsDb,
          {
            runId,
            nodeKey: body.nodeKey,
            status: nodeStatus,
            ...(body.processedCount !== undefined ? { processedCount: body.processedCount } : {}),
            ...(body.totalCount !== undefined ? { totalCount: body.totalCount } : {}),
            ...(nodeSummary !== undefined ? { summary: nodeSummary } : {}),
            ...(body.data !== undefined ? { data: body.data } : {}),
            ...(body.errorDetail !== undefined ? { errorDetail: body.errorDetail } : {}),
          },
          timestamp,
        );
        if (body.skipRemaining && body.skipRemaining.length > 0) {
          for (const key of body.skipRemaining) {
            await updateSyncNode(
              options.logisticsDb,
              {
                runId,
                nodeKey: key,
                status: "skipped",
                summary: body.skipSummary ?? "前置节点执行失败，已跳过。",
              },
              timestamp,
            );
          }
        }
        if (body.exportImportStatus) {
          await markInboundExportStatus(
            options.logisticsDb,
            body.exportImportStatus.exportId,
            body.exportImportStatus.status,
            body.exportImportStatus.detail ?? null,
            timestamp,
          );
        }
        return c.json({ ok: true, ...(bindCounts ? { bindCounts } : {}) }, 200);
      },
    )
    .post(
      "/logistics/sync-runs/:runId/ingest-miaoshou",
      zValidator("json", workerLogisticsIngestMiaoshouSchema),
      async (c) => {
        if (!options.logisticsDb) {
          throw new AppError({
            status: 503,
            code: "logistics_db_unavailable",
            title: "Logistics database unavailable",
            detail: "Logistics schema context is not attached to worker routes.",
          });
        }
        const runId = c.req.param("runId");
        const body = c.req.valid("json");
        let records = body.records;
        if (!records) {
          const openApiConfig = options.miaoshouOpenApiConfig ?? createMiaoshouOpenApiConfigFromEnv();
          if (!openApiConfig) {
            throw new AppError({
              status: 400,
              code: "miaoshou_openapi_not_configured",
              title: "Miaoshou OpenAPI not configured",
              detail: "Either pass records from browser collection or configure MIAOSHOU_OPENAPI_*.",
            });
          }
          const client = createMiaoshouOpenApiClient(openApiConfig, { now });
          records = await client.collectPendingInbound();
        }
        const timestamp = now();
        await markLogisticsConnection(options.logisticsDb, "miaoshou", "connected", timestamp);

        const filtered = records.filter((item) => item.orderNo !== LOGISTICS_EXCLUDED_ORDER);
        const alreadyExported = await listExportedOrderNos(
          options.logisticsDb,
          filtered.map((item) => item.orderNo),
        );

        const counts = {
          sourceCount: filtered.length,
          linkedCount: 0,
          updatedCount: 0,
          unchangedCount: 0,
          pendingCount: 0,
          errorCount: 0,
        };
        const exportRows: LogisticsInboundExportRow[] = [];
        await clearSyncRunItems(options.logisticsDb, runId);

        for (const record of filtered) {
          const purchaseOrderNo = record.purchaseNos[0]?.trim() ?? "";
          if (!purchaseOrderNo) {
            counts.errorCount += 1;
            await recordSyncItem(
              options.logisticsDb,
              {
                runId,
                orderNo: record.orderNo,
                purchaseOrderNo: "",
                carrier: record.carrier,
                tracking: record.tracking,
                quantity: record.quantity,
                status: "missing_purchase_no",
                detail: "妙手记录缺少采购单号。",
              },
              timestamp,
            );
            continue;
          }
          if (alreadyExported.has(record.orderNo)) {
            counts.unchangedCount += 1;
            await recordSyncItem(
              options.logisticsDb,
              {
                runId,
                orderNo: record.orderNo,
                purchaseOrderNo,
                carrier: record.carrier,
                tracking: record.tracking,
                quantity: record.quantity,
                status: "already_exported",
                detail: "订单已包含在历史入库单中，已跳过。",
              },
              timestamp,
            );
            continue;
          }
          counts.pendingCount += 1;
          exportRows.push({
            orderNo: record.orderNo,
            carrier: record.carrier,
            tracking: record.tracking,
            quantity: record.quantity,
            purchaseOrderNo,
          });
          await recordSyncItem(
            options.logisticsDb,
            {
              runId,
              orderNo: record.orderNo,
              purchaseOrderNo,
              carrier: record.carrier,
              tracking: record.tracking,
              quantity: record.quantity,
              status: "pending_export",
              detail: "已加入本次入库单导出。",
            },
            timestamp,
          );
        }

        let createdExport: {
          exportId: string;
          fileName: string;
          rowCount: number;
          rows: LogisticsInboundExportRow[];
          fileContentBase64: string;
        } | undefined;
        if (exportRows.length > 0) {
          const fileName = `shopmell-inbound-${timestamp.toISOString().replace(/[:.]/g, "-")}.xlsx`;
          const exportDir = options.logisticsExportDir ?? join(options.mediaDir ?? "/tmp", "logistics-exports");
          const filePath = join(exportDir, fileName);
          const workbookBytes = buildInboundWorkbookBytes(exportRows);
          const record = await createInboundExport(
            options.logisticsDb,
            {
              runId,
              fileName,
              filePath,
              rows: exportRows,
            },
            timestamp,
          );
          createdExport = {
            exportId: record.exportId,
            fileName: record.fileName,
            rowCount: record.rowCount,
            rows: record.rows,
            fileContentBase64: Buffer.from(workbookBytes).toString("base64"),
          };
        }

        return c.json(
          {
            counts,
            ...(createdExport ? { export: createdExport } : {}),
          },
          200,
        );
      },
    )
    .post(
      "/logistics/refresh-runs/:refreshId/prepare",
      zValidator("json", workerLogisticsRefreshPrepareSchema),
      async (c) => {
        if (!options.logisticsDb) {
          throw new AppError({
            status: 503,
            code: "logistics_db_unavailable",
            title: "Logistics database unavailable",
            detail: "Logistics schema context is not attached to worker routes.",
          });
        }
        const refreshId = c.req.param("refreshId");
        const body = c.req.valid("json");
        const timestamp = now();
        await startRefreshRun(options.logisticsDb, refreshId, timestamp);
        const [exportsList, settings] = await Promise.all([
          listAllInboundExportsWithPath(options.logisticsDb),
          getLogisticsSettings(options.logisticsDb),
        ]);

        const counts = {
          checkedExportCount: exportsList.length,
          checkedOrderCount: 0,
          updatedOrderCount: 0,
          shopmellUpdatedCount: 0,
          errorCount: 0,
        };

        if (exportsList.length === 0) {
          return c.json(
            { needsBrowserMiaoshou: false, settings, counts, shopmellUpdates: [] },
            200,
          );
        }

        const allOrderNos = [
          ...new Set(exportsList.flatMap((record) => record.rows.map((row) => row.orderNo))),
        ];
        counts.checkedOrderCount = allOrderNos.length;
        if (allOrderNos.length === 0) {
          return c.json(
            { needsBrowserMiaoshou: false, settings, counts, shopmellUpdates: [] },
            200,
          );
        }

        const [storedPurchaseNos, existingLinks] = await Promise.all([
          listExportOrderPurchaseNos(options.logisticsDb, allOrderNos),
          listOrderLinks(options.logisticsDb, allOrderNos),
        ]);

        const targets: ProcurementLogisticsTarget[] = [];
        for (const record of exportsList) {
          for (const row of record.rows) {
            const purchaseOrderNo = resolvePurchaseOrderNo(row, storedPurchaseNos);
            targets.push({
              orderNo: row.orderNo,
              ...(purchaseOrderNo ? { purchaseOrderNo } : {}),
            });
          }
        }

        let freshByOrderNo: Map<string, ProcurementLogistics>;
        if (body.freshRecords) {
          freshByOrderNo = new Map(body.freshRecords.map((item) => [item.orderNo, item]));
        } else {
          const openApiConfig = options.miaoshouOpenApiConfig ?? createMiaoshouOpenApiConfigFromEnv();
          const rawMode = resolveMiaoshouSourceMode();
          if (!openApiConfig || rawMode === "browser") {
            return c.json(
              { needsBrowserMiaoshou: true, targets, settings, counts, shopmellUpdates: [] },
              200,
            );
          }
          const client = createMiaoshouOpenApiClient(openApiConfig, { now });
          freshByOrderNo = await client.queryByOrders(targets);
        }

        const refreshIso = timestamp.toISOString();
        const shopmellUpdatesByOrder = new Map<string, ShopmellWaybillUpdateInput>();

        for (const record of exportsList) {
          let fileChanged = false;
          let metadataChanged = false;
          const nextRows: LogisticsInboundExportRow[] = [];
          const siblingPlansByPurchaseNo = collectUniqueSiblingPlans(
            record.rows,
            storedPurchaseNos,
            existingLinks,
          );

          for (const row of record.rows) {
            const fresh = freshByOrderNo.get(row.orderNo);
            const purchaseOrderNo = resolvePurchaseOrderNo(row, storedPurchaseNos, fresh);
            const linkedPlanNo =
              row.shopmellPlanNo
              ?? existingLinks.get(row.orderNo)?.planNo
              ?? (purchaseOrderNo ? siblingPlansByPurchaseNo.get(purchaseOrderNo) ?? null : null);

            let nextRow: LogisticsInboundExportRow = {
              ...row,
              ...(purchaseOrderNo && !row.purchaseOrderNo ? { purchaseOrderNo } : {}),
              ...(linkedPlanNo && !row.shopmellPlanNo ? { shopmellPlanNo: linkedPlanNo } : {}),
            };
            if (
              (purchaseOrderNo && !row.purchaseOrderNo)
              || (linkedPlanNo && !row.shopmellPlanNo)
            ) {
              metadataChanged = true;
            }

            if (hasLogisticsUpgrade(row, fresh)) {
              const previousTracking = row.previousTracking || row.tracking;
              nextRow = {
                ...nextRow,
                carrier: fresh!.carrier,
                tracking: fresh!.tracking,
                previousTracking,
                logisticsUpdatedAt: refreshIso,
              };
              fileChanged = true;
              metadataChanged = true;
              counts.updatedOrderCount += 1;

              if (record.importStatus === "imported") {
                nextRow.shopmellSyncStatus = "pending";
                nextRow.shopmellSyncDetail = "采购物流已更新，待回写 ShopMell。";
              }
            }

            if (
              record.importStatus === "imported"
              && nextRow.previousTracking
              && SHOPMELL_RETRYABLE_STATUSES.has(nextRow.shopmellSyncStatus ?? "pending")
            ) {
              shopmellUpdatesByOrder.set(nextRow.orderNo, {
                orderNo: nextRow.orderNo,
                ...(purchaseOrderNo ? { purchaseOrderNo } : {}),
                previousTracking: nextRow.previousTracking,
                ...(nextRow.shopmellPlanNo ? { planNo: nextRow.shopmellPlanNo } : {}),
                carrier: nextRow.carrier,
                tracking: nextRow.tracking,
              });
            }

            nextRows.push(nextRow);
          }

          if (fileChanged) {
            await updateInboundExportRows(
              options.logisticsDb,
              record.exportId,
              nextRows,
              timestamp,
              timestamp,
            );
          } else if (metadataChanged) {
            await updateInboundExportContent(options.logisticsDb, record.exportId, nextRows, timestamp);
          }
        }

        return c.json(
          {
            needsBrowserMiaoshou: false,
            settings,
            counts,
            shopmellUpdates: [...shopmellUpdatesByOrder.values()],
          },
          200,
        );
      },
    )
    .post(
      "/logistics/refresh-runs/:refreshId/apply-waybills",
      zValidator("json", workerLogisticsApplyWaybillsSchema),
      async (c) => {
        if (!options.logisticsDb) {
          throw new AppError({
            status: 503,
            code: "logistics_db_unavailable",
            title: "Logistics database unavailable",
            detail: "Logistics schema context is not attached to worker routes.",
          });
        }
        const body = c.req.valid("json");
        const timestamp = now();
        const exportsList = await listAllInboundExportsWithPath(options.logisticsDb);
        let shopmellUpdatedCount = 0;
        let errorCount = 0;

        if (body.failure) {
          const targetSet = new Set(body.failure.orderNos);
          for (const record of exportsList) {
            let changed = false;
            const updatedRows = record.rows.map((row) => {
              if (!targetSet.has(row.orderNo)) return row;
              changed = true;
              return {
                ...row,
                shopmellSyncStatus: body.failure!.status,
                shopmellSyncDetail: body.failure!.detail,
              };
            });
            if (changed) {
              await updateInboundExportRows(
                options.logisticsDb,
                record.exportId,
                updatedRows,
                timestamp,
                timestamp,
              );
            }
          }
          if (body.failure.status === "needs_login") {
            await markLogisticsConnection(options.logisticsDb, "shopmell", "needs_login", timestamp);
          }
          return c.json({ shopmellUpdatedCount: 0, errorCount: body.failure.orderNos.length }, 200);
        }

        const results = (body.results ?? []) as ShopmellWaybillUpdateResult[];
        const byOrder = new Map(results.map((item) => [item.orderNo, item]));
        const allOrderNos = [...new Set(exportsList.flatMap((r) => r.rows.map((row) => row.orderNo)))];
        const storedPurchaseNos = await listExportOrderPurchaseNos(options.logisticsDb, allOrderNos);
        const syncedAt = timestamp.toISOString();

        for (const record of exportsList) {
          let rowUpdated = false;
          const updatedRows: LogisticsInboundExportRow[] = [];
          for (const row of record.rows) {
            const result = byOrder.get(row.orderNo);
            if (!result) {
              updatedRows.push(row);
              continue;
            }
            rowUpdated = true;
            if (result.planNo) {
              const po =
                row.purchaseOrderNo
                || storedPurchaseNos.get(row.orderNo)
                || row.previousTracking
                || row.tracking;
              await linkOrder(options.logisticsDb, row.orderNo, po, result.planNo, timestamp);
            }
            if (result.status === "synced") {
              shopmellUpdatedCount += 1;
              const next: LogisticsInboundExportRow = {
                ...row,
                shopmellPlanNo: result.planNo ?? row.shopmellPlanNo ?? null,
                shopmellSyncStatus: "synced",
                shopmellSyncDetail: result.detail ?? "已同步更新 ShopMell 运单信息。",
                shopmellSyncedAt: syncedAt,
              };
              delete next.previousTracking;
              updatedRows.push(next);
            } else {
              if (result.status === "ambiguous" || result.status === "failed") {
                errorCount += 1;
              }
              updatedRows.push({
                ...row,
                ...(result.planNo ? { shopmellPlanNo: result.planNo } : {}),
                shopmellSyncStatus: result.status,
                shopmellSyncDetail: result.detail ?? null,
              });
            }
          }
          if (rowUpdated) {
            await updateInboundExportRows(
              options.logisticsDb,
              record.exportId,
              updatedRows,
              timestamp,
              timestamp,
            );
          }
        }

        return c.json({ shopmellUpdatedCount, errorCount }, 200);
      },
    )
    .post(
      "/publishing/batch-prepare",
      zValidator("json", workerPublishingBatchPrepareSchema),
      async (c) => {
        if (
          !options.publishingDb
          || !options.publishingDataDir
          || !options.publishingAdapters
        ) {
          throw new AppError({
            status: 503,
            code: "publishing_db_unavailable",
            title: "Publishing context unavailable",
            detail: "Publishing schema context is not attached to worker routes.",
          });
        }
        const body = c.req.valid("json");
        try {
          const result = await batchPublishPlatformDrafts(
            options.publishingDb,
            options.publishingDataDir,
            options.publishingAdapters,
            options.publishingCollectionPort,
            body.body,
            body.idempotencyKey,
            now(),
            options.publishingSelectionPort,
            options.publishingStorePort,
          );
          return c.json({ ...result.response, idempotent: result.idempotent }, 200);
        } catch (error) {
          if (error instanceof PublishingRequestError) {
            throw new AppError({
              status: error.status,
              code: error.code,
              title: "Publishing batch prepare failed",
              detail: error.message,
            });
          }
          throw error;
        }
      },
    )
    .get("/publishing/attempts/:attemptId", async (c) => {
      if (!options.publishingDb) {
        throw new AppError({
          status: 503,
          code: "publishing_db_unavailable",
          title: "Publishing database unavailable",
          detail: "Publishing schema context is not attached to worker routes.",
        });
      }
      const attemptId = c.req.param("attemptId");
      const row = await options.publishingDb.queryOne<{
        attemptId: string;
        draftId: string;
        revisionId: string;
        storeId: string;
        platformStoreId: string;
        platform: string;
        categoryId: string;
        submissionMode: string;
        status: string;
        currentStep: string | null;
        productCode: string | null;
        contentJson: string;
        bindingExternalStoreId: string | null;
      }>(
        `
          SELECT a.attempt_id AS "attemptId",
            a.draft_id AS "draftId",
            a.revision_id AS "revisionId",
            a.store_id AS "storeId",
            s.platform_store_id AS "platformStoreId",
            s.platform AS platform,
            t.category_id AS "categoryId",
            a.submission_mode AS "submissionMode",
            a.status AS status,
            a.current_step AS "currentStep",
            a.product_code AS "productCode",
            r.content_json AS "contentJson",
            a.binding_external_store_id AS "bindingExternalStoreId"
          FROM publication_attempts a
          JOIN target_stores s ON s.store_id = a.store_id
          JOIN publishing_drafts d ON d.draft_id = a.draft_id
          JOIN placement_tasks t ON t.task_id = d.task_id
          JOIN draft_revisions r ON r.revision_id = a.revision_id
          WHERE a.attempt_id = $1 AND a.history_removed_at IS NULL
        `,
        [attemptId],
      );
      if (!row) {
        throw new AppError({
          status: 404,
          code: "attempt_not_found",
          title: "Publication attempt not found",
          detail: `Publication attempt ${attemptId} does not exist.`,
        });
      }
      const stepRows = await options.publishingDb.query<{ step: string }>(
        `
          SELECT step FROM publication_step_evidence
          WHERE attempt_id = $1 AND status = 'completed'
          ORDER BY completed_at ASC
        `,
        [attemptId],
      );
      const ziniaoBinding = options.storeDb
        ? await getStoreBrowserBinding(options.storeDb, row.storeId, "ziniao").catch(() => undefined)
        : undefined;
      const openApiCreds = options.storeDb
        ? await getStoreOpenApiCredentials(options.storeDb, row.storeId).catch(() => undefined)
        : undefined;
      const content = JSON.parse(row.contentJson) as Record<string, unknown>;
      const contentProductCode =
        content.productCode && typeof content.productCode === "object"
          ? (content.productCode as { value?: unknown }).value
          : undefined;
      const productCode =
        row.productCode?.trim()
        || (typeof contentProductCode === "string" ? contentProductCode.trim() : "");
      const isOpenApi =
        row.bindingExternalStoreId === "openapi" || Boolean(openApiCreds);

      return c.json(
        {
          attempt: {
            attemptId: row.attemptId,
            draftId: row.draftId,
            revisionId: row.revisionId,
            storeId: row.storeId,
            externalStoreId:
              ziniaoBinding?.externalStoreId ?? row.bindingExternalStoreId ?? null,
            externalStoreName: ziniaoBinding?.externalStoreName ?? null,
            platformStoreId: row.platformStoreId,
            platform: row.platform,
            categoryId: row.categoryId,
            submissionMode: row.submissionMode,
            status: row.status,
            currentStep: row.currentStep,
            productCode,
            content,
            completedSteps: stepRows.map((entry) => entry.step),
            isOpenApi,
          },
        },
        200,
      );
    })
    .post(
      "/publishing/attempts/:attemptId/step-result",
      zValidator("json", workerPublishingStepResultSchema),
      async (c) => {
        if (!options.publishingDb) {
          throw new AppError({
            status: 503,
            code: "publishing_db_unavailable",
            title: "Publishing database unavailable",
            detail: "Publishing schema context is not attached to worker routes.",
          });
        }
        const attemptId = c.req.param("attemptId");
        const body = c.req.valid("json");
        const timestamp = now();
        const iso = timestamp.toISOString();

        const existing = await options.publishingDb.queryOne<{
          submissionMode: string;
        }>(
          `
            SELECT submission_mode AS "submissionMode"
            FROM publication_attempts
            WHERE attempt_id = $1 AND history_removed_at IS NULL
          `,
          [attemptId],
        );
        if (!existing) {
          throw new AppError({
            status: 404,
            code: "attempt_not_found",
            title: "Publication attempt not found",
            detail: `Publication attempt ${attemptId} does not exist.`,
          });
        }

        const nextStep =
          body.status === "succeeded"
            ? (nextPublicationStep(existing.submissionMode, body.step) ?? body.step)
            : body.step;
        let nextAttemptStatus = "filling";
        let platformReason: string | null = null;
        let submittedAtValue: string | null = null;
        if (body.status === "paused_auth") {
          nextAttemptStatus = "awaiting_connection";
          platformReason = body.reason ?? "login_required";
        } else if (body.status === "failed") {
          nextAttemptStatus = "failed";
          platformReason = body.reason ?? "step_failed";
        } else if (body.status === "rejected") {
          nextAttemptStatus = "rejected";
          platformReason = body.reason ?? "platform_rejected";
        } else if (body.status === "published") {
          nextAttemptStatus = "published";
          submittedAtValue = iso;
        } else if (body.status === "platform_processing") {
          nextAttemptStatus = "platform_processing";
          submittedAtValue = iso;
        } else if (body.step === "status_sync") {
          nextAttemptStatus = "published";
          submittedAtValue = iso;
        } else if (body.step === "automatic_submission") {
          nextAttemptStatus = "platform_processing";
          submittedAtValue = iso;
        } else if (body.step === "manual_review") {
          nextAttemptStatus = "awaiting_manual_submit";
        }

        const evidenceStatus =
          body.status === "failed"
            ? "failed"
            : body.status === "paused_auth"
              ? "paused"
              : "completed";

        await options.publishingDb.transaction(async (tx) => {
          await tx.execute(
            `
              INSERT INTO publication_step_evidence (
                attempt_id, step, status, evidence_json, completed_at
              ) VALUES ($1, $2, $3, $4, $5)
              ON CONFLICT (attempt_id, step) DO UPDATE SET
                status = excluded.status,
                evidence_json = excluded.evidence_json,
                completed_at = excluded.completed_at
            `,
            [
              attemptId,
              body.step,
              evidenceStatus,
              JSON.stringify(body.evidence ?? {}),
              iso,
            ],
          );

          await tx.execute(
            `
              UPDATE publication_attempts
              SET status = $1,
                current_step = $2,
                platform_product_id = COALESCE($3, platform_product_id),
                platform_reason = $4,
                last_synced_at = $5,
                submitted_at = COALESCE(submitted_at, $6),
                binding_external_store_id = COALESCE($7, binding_external_store_id),
                binding_platform_store_id = COALESCE($8, binding_platform_store_id),
                binding_target_id = COALESCE($9, binding_target_id),
                binding_revision_id = COALESCE($10, binding_revision_id),
                binding_product_code = COALESCE($11, binding_product_code)
              WHERE attempt_id = $12 AND history_removed_at IS NULL
            `,
            [
              nextAttemptStatus,
              nextStep,
              body.platformProductId ?? null,
              platformReason,
              iso,
              submittedAtValue,
              body.binding?.externalStoreId ?? null,
              body.binding?.platformStoreId ?? null,
              body.binding?.targetId ?? null,
              body.binding?.revisionId ?? null,
              body.binding?.productCode ?? null,
              attemptId,
            ],
          );

          await tx.execute(
            `
              INSERT INTO publication_observations (
                observation_id, attempt_id, status, platform_product_id, reason, observed_at
              ) VALUES ($1, $2, $3, $4, $5, $6)
            `,
            [
              randomUUID(),
              attemptId,
              nextAttemptStatus,
              body.platformProductId ?? null,
              platformReason,
              iso,
            ],
          );
        });

        await recordPublishingOperation(
          options.publishingDb,
          "publication_worker_step_reported",
          "publication_attempt",
          attemptId,
          {
            step: body.step,
            resultStatus: body.status,
            attemptStatus: nextAttemptStatus,
          },
          timestamp,
        );

        return c.json(
          {
            attemptId,
            step: body.step,
            status: nextAttemptStatus,
          },
          200,
        );
      },
    )
    .post("/publishing/attempts/:attemptId/run-openapi", async (c) => {
      if (
        !options.publishingDb
        || !options.publishingDataDir
        || !options.publishingAdapters
      ) {
        throw new AppError({
          status: 503,
          code: "publishing_db_unavailable",
          title: "Publishing context unavailable",
          detail: "Publishing schema context is not attached to worker routes.",
        });
      }
      const attemptId = c.req.param("attemptId");
      const timestamp = now();
      try {
        await options.publishingDb.execute(
          `
            UPDATE publication_attempts
            SET binding_external_store_id = COALESCE(binding_external_store_id, 'openapi'),
              status = CASE WHEN status = 'awaiting_connection' THEN 'queued' ELSE status END
            WHERE attempt_id = $1 AND history_removed_at IS NULL
          `,
          [attemptId],
        );
        await processPublicationBatch(
          options.publishingDb,
          options.publishingDataDir,
          options.publishingAdapters,
          timestamp,
        );
        const attempt = await getPublicationAttempt(options.publishingDb, attemptId);
        return c.json({ attempt }, 200);
      } catch (error) {
        if (error instanceof PublishingRequestError) {
          throw new AppError({
            status: error.status,
            code: error.code,
            title: "OpenAPI publishing run failed",
            detail: error.message,
          });
        }
        throw error;
      }
    })
    .post("/media/upload", async (c) => {
      const formData = await c.req.formData();
      const fileEntry = formData.get("file");
      if (!(fileEntry instanceof File)) {
        throw new AppError({
          status: 400,
          code: "missing_media_file",
          title: "Missing media file",
          detail: "Multipart field 'file' is required.",
        });
      }
      const scopeEntry = formData.get("scope");
      const scope = typeof scopeEntry === "string" ? scopeEntry : undefined;
      const arrayBuffer = await fileEntry.arrayBuffer();
      const saved = await mediaStorage.saveMedia({
        bytes: new Uint8Array(arrayBuffer),
        mimeType: fileEntry.type || "application/octet-stream",
        ...(fileEntry.name ? { filename: fileEntry.name } : {}),
        ...(scope !== undefined ? { scope } : {}),
      });
      return c.json(saved, 201);
    })
    .post(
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
    )
    .get("/media/:mediaId", async (c) => {
      const mediaId = c.req.param("mediaId");
      const media = await mediaStorage.readMedia(mediaId);
      if (!media) {
        throw new AppError({
          status: 404,
          code: "media_not_found",
          title: "Media not found",
          detail: `Media ${mediaId} does not exist.`,
        });
      }
      return new Response(new Uint8Array(media.bytes), {
        status: 200,
        headers: {
          "content-type": media.mimeType,
          "cache-control": "private, max-age=31536000, immutable",
        },
      });
    });
}
