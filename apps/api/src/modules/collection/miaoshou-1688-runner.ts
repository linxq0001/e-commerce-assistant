import type { AppDatabase } from "../../db/pool.js";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { enqueueJob } from "../../jobs/queue.js";

type EnqueuedJobRecord = Awaited<ReturnType<typeof enqueueJob>>;
import type { MiaoshouOpenApiConfig } from "../logistics/miaoshou-openapi.js";
import { MiaoshouOpenApiError } from "../logistics/miaoshou-openapi.js";
import type { AlibabaSizeConfig, AlibabaSupplierMatch } from "../selection/ports.js";
import { persistCollectedProduct } from "./collected-product-store.js";
import {
  buildCapturedProductFromMiaoshouDetail,
  createMiaoshou1688Client,
  enrich1688CandidateWithMiaoshouDetail,
  MIAOSHOU_1688_PARSER_VERSION,
  resolveMiaoshou1688OpenApiConfig,
  resolveMiaoshou1688SourceMode,
  type Miaoshou1688Client,
  type Miaoshou1688SourceMode,
} from "./miaoshou-1688-openapi.js";
import type { SourcePlatform } from "./types.js";

export interface Miaoshou1688RuntimeOptions {
  miaoshouOpenApiConfig?: MiaoshouOpenApiConfig;
  miaoshou1688Client?: Miaoshou1688Client;
  miaoshou1688SourceMode?: Miaoshou1688SourceMode;
  miaoshou1688ExecuteInline?: boolean;
  fetchImpl?: typeof fetch;
}

export interface DispatchCollectionBatchDeps extends Miaoshou1688RuntimeOptions {
  collectionDb: SchemaDatabase;
  appDb: AppDatabase;
  mediaDir: string;
  now: () => Date;
}

export interface DispatchCollectionBatchInput {
  batchId: string;
  platforms: SourcePlatform[];
  itemId?: string;
}

export function resolveMiaoshou1688Execution(
  options: Miaoshou1688RuntimeOptions = {},
): {
  mode: Miaoshou1688SourceMode;
  client: Miaoshou1688Client | undefined;
  shouldUseOpenApi: boolean;
} {
  const mode = options.miaoshou1688SourceMode ?? resolveMiaoshou1688SourceMode();
  if (mode === "browser") {
    return { mode, client: undefined, shouldUseOpenApi: false };
  }
  if (options.miaoshou1688Client) {
    return { mode, client: options.miaoshou1688Client, shouldUseOpenApi: true };
  }
  const config = resolveMiaoshou1688OpenApiConfig(options.miaoshouOpenApiConfig);
  if (!config) {
    return { mode, client: undefined, shouldUseOpenApi: mode === "openapi" };
  }
  return {
    mode,
    client: createMiaoshou1688Client(config, {
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    }),
    shouldUseOpenApi: true,
  };
}

export async function dispatchCollectionBatchWork(
  deps: DispatchCollectionBatchDeps,
  input: DispatchCollectionBatchInput,
): Promise<{ jobs: EnqueuedJobRecord[]; cloudHandledPlatforms: SourcePlatform[] }> {
  const jobs: EnqueuedJobRecord[] = [];
  const cloudHandledPlatforms: SourcePlatform[] = [];
  const execution = resolveMiaoshou1688Execution(deps);

  for (const platform of input.platforms) {
    if (platform === "1688" && execution.shouldUseOpenApi) {
      cloudHandledPlatforms.push(platform);
      const runPromise = runMiaoshou1688BatchItems({
        collectionDb: deps.collectionDb,
        appDb: deps.appDb,
        mediaDir: deps.mediaDir,
        batchId: input.batchId,
        ...(input.itemId ? { itemId: input.itemId } : {}),
        mode: execution.mode,
        client: execution.client,
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        now: deps.now,
      });
      if (deps.miaoshou1688ExecuteInline) {
        await runPromise;
      } else {
        void runPromise.catch(() => undefined);
      }
      continue;
    }

    const job = await enqueueJob(deps.appDb, {
      type: "collection.batch.run",
      capability: platform,
      payload: {
        batchId: input.batchId,
        ...(input.itemId ? { itemId: input.itemId } : {}),
        platform,
      },
    });
    jobs.push(job);
  }

  return { jobs, cloudHandledPlatforms };
}

type PendingCollectionItemRow = {
  itemId: string;
  submittedUrl: string;
  canonicalUrl: string;
  platformProductId: string | null;
};

export async function runMiaoshou1688BatchItems(input: {
  collectionDb: SchemaDatabase;
  appDb: AppDatabase;
  mediaDir: string;
  batchId: string;
  itemId?: string;
  mode: Miaoshou1688SourceMode;
  client: Miaoshou1688Client | undefined;
  fetchImpl?: typeof fetch;
  now: () => Date;
}): Promise<void> {
  const { collectionDb, appDb, mediaDir, batchId, itemId, mode, client, fetchImpl, now } = input;
  const rows = itemId
    ? await collectionDb.query<PendingCollectionItemRow>(
        `
          SELECT item_id AS "itemId", submitted_url AS "submittedUrl",
            canonical_url AS "canonicalUrl", platform_product_id AS "platformProductId"
          FROM collection_items
          WHERE batch_id = $1 AND item_id = $2 AND platform = '1688' AND status = 'queued'
          ORDER BY created_at ASC
        `,
        [batchId, itemId],
      )
    : await collectionDb.query<PendingCollectionItemRow>(
        `
          SELECT item_id AS "itemId", submitted_url AS "submittedUrl",
            canonical_url AS "canonicalUrl", platform_product_id AS "platformProductId"
          FROM collection_items
          WHERE batch_id = $1 AND platform = '1688' AND status = 'queued'
          ORDER BY created_at ASC
        `,
        [batchId],
      );

  if (rows.length === 0) return;

  await collectionDb.execute(
    `UPDATE collection_batches SET status = 'collecting', updated_at = $1 WHERE batch_id = $2`,
    [now().toISOString(), batchId],
  );

  const startedAtMs = Date.now();
  const handleItemResult = async (
    row: PendingCollectionItemRow,
    fetched: { offerId: string; canonicalUrl: string; detailId: number; cleanedUp: boolean; detail: Parameters<typeof buildCapturedProductFromMiaoshouDetail>[0]["detail"] },
  ): Promise<void> => {
    const captured = await buildCapturedProductFromMiaoshouDetail({
      submittedUrl: row.submittedUrl,
      offerId: fetched.offerId,
      canonicalUrl: fetched.canonicalUrl,
      detail: fetched.detail,
      ...(fetchImpl ? { fetchImpl } : {}),
    });

    const saved = await persistCollectedProduct(collectionDb, mediaDir, {
      itemId: row.itemId,
      platform: "1688",
      submittedUrl: row.submittedUrl,
      parserVersion: MIAOSHOU_1688_PARSER_VERSION,
      captured,
      now: now(),
    });
    console.info(
      `[miaoshou-1688] done batch=${batchId} item=${row.itemId} offer=${fetched.offerId} detailId=${fetched.detailId} media=${captured.mediaCandidates.length} cleanedUp=${fetched.cleanedUp} duplicate=${saved.duplicate} elapsedMs=${Date.now() - startedAtMs}`,
    );

    if (saved.duplicate) {
      await collectionDb.execute(
        `
          UPDATE collection_items
          SET platform_product_id = $1, canonical_url = $2, status = 'duplicate',
            source_product_id = $3, error_code = NULL, error_detail = NULL,
            updated_at = $4
          WHERE item_id = $5
        `,
        [
          captured.productId,
          captured.canonicalUrl,
          saved.sourceProductId,
          now().toISOString(),
          row.itemId,
        ],
      );
    }
  };

  const handleItemError = async (row: PendingCollectionItemRow, error: unknown): Promise<void> => {
    const errorDetail = error instanceof Error ? error.message : String(error);
    console.warn(
      `[miaoshou-1688] failed batch=${batchId} item=${row.itemId} mode=${mode} elapsedMs=${Date.now() - startedAtMs} reason=${errorDetail}`,
    );
    if (mode === "auto") {
      await collectionDb.execute(
        `
          UPDATE collection_items
          SET status = 'queued', error_code = NULL, error_detail = NULL, updated_at = $1
          WHERE item_id = $2
        `,
        [now().toISOString(), row.itemId],
      );
      await enqueueJob(appDb, {
        type: "collection.batch.run",
        capability: "1688",
        payload: { batchId, itemId: row.itemId, platform: "1688" },
      });
    } else {
      const errorCode =
        error instanceof MiaoshouOpenApiError ? error.code || "miaoshou_1688_failed" : "miaoshou_1688_failed";
      await collectionDb.execute(
        `
          UPDATE collection_items
          SET status = 'failed', error_code = $1, error_detail = $2, updated_at = $3
          WHERE item_id = $4
        `,
        [errorCode, errorDetail, now().toISOString(), row.itemId],
      );
    }
  };

  if (rows.length > 1 && client?.fetch1688DetailsBatch) {
    const startTs = now().toISOString();
    for (const row of rows) {
      await collectionDb.execute(
        `UPDATE collection_items SET status = 'collecting', updated_at = $1 WHERE item_id = $2`,
        [startTs, row.itemId],
      );
    }
    console.info(
      `[miaoshou-1688] start-batch batch=${batchId} count=${rows.length}`,
    );
    await client.fetch1688DetailsBatch(
      rows.map((row) => row.canonicalUrl || row.submittedUrl),
      {
        onItemSettled: async (outcome, index) => {
          const row = rows[index];
          if (!row) return;
          try {
            if (outcome.result) {
              await handleItemResult(row, outcome.result);
            } else {
              await handleItemError(row, outcome.error ?? new Error("妙手批量采集失败"));
            }
          } catch (error) {
            await handleItemError(row, error);
          }
        },
      },
    );
  } else {
    for (const row of rows) {
      const startTs = now().toISOString();
      await collectionDb.execute(
        `UPDATE collection_items SET status = 'collecting', updated_at = $1 WHERE item_id = $2`,
        [startTs, row.itemId],
      );

      try {
        if (!client) {
          throw new MiaoshouOpenApiError(
            "已配置 MIAOSHOU_1688_SOURCE_MODE=openapi，但未设置 MIAOSHOU_OPENAPI_APP_KEY / MIAOSHOU_OPENAPI_APP_SECRET。",
            "miaoshou_config_missing",
          );
        }

        console.info(
          `[miaoshou-1688] start batch=${batchId} item=${row.itemId} url=${row.canonicalUrl || row.submittedUrl}`,
        );
        const fetched = await client.fetch1688Detail(row.canonicalUrl || row.submittedUrl);
        await handleItemResult(row, fetched);
      } catch (error) {
        await handleItemError(row, error);
      }
    }
  }

  await recomputeCollectionBatchStatus(collectionDb, batchId, now());
}

async function recomputeCollectionBatchStatus(
  collectionDb: SchemaDatabase,
  batchId: string,
  now: Date,
): Promise<void> {
  const items = await collectionDb.query<{ status: string }>(
    `SELECT status FROM collection_items WHERE batch_id = $1`,
    [batchId],
  );
  if (items.length === 0) return;

  const statuses = items.map((item) => item.status);
  let batchStatus: string;
  if (statuses.some((s) => s === "collecting")) {
    batchStatus = "collecting";
  } else if (statuses.some((s) => s === "queued")) {
    batchStatus = "queued";
  } else if (statuses.some((s) => s === "needs_login")) {
    batchStatus = "needs_login";
  } else {
    const hasSuccess = statuses.some((s) => s === "succeeded" || s === "duplicate");
    const hasFailure = statuses.some(
      (s) => s === "failed" || s === "interrupted" || s === "cancelled",
    );
    batchStatus = hasSuccess && hasFailure ? "partial" : hasSuccess ? "succeeded" : "failed";
  }

  await collectionDb.execute(
    `UPDATE collection_batches SET status = $1, updated_at = $2 WHERE batch_id = $3`,
    [batchStatus, now.toISOString(), batchId],
  );
}

export async function enrich1688SuppliersViaMiaoshou(input: {
  candidates: AlibabaSupplierMatch[];
  sizeConfig?: AlibabaSizeConfig;
  runtime?: Miaoshou1688RuntimeOptions;
  fallbackToBrowser?: (
    failedCandidates: AlibabaSupplierMatch[],
  ) => Promise<{ items: AlibabaSupplierMatch[]; warnings: string[] }>;
}): Promise<{ items: AlibabaSupplierMatch[]; warnings: string[] }> {
  const { candidates, sizeConfig, runtime, fallbackToBrowser } = input;
  const execution = resolveMiaoshou1688Execution(runtime);

  if (!execution.shouldUseOpenApi) {
    if (fallbackToBrowser) {
      return await fallbackToBrowser(candidates);
    }
    return { items: candidates, warnings: [] };
  }

  if (!execution.client) {
    const message =
      "已配置 MIAOSHOU_1688_SOURCE_MODE=openapi，但未设置 MIAOSHOU_OPENAPI_APP_KEY / MIAOSHOU_OPENAPI_APP_SECRET。";
    return { items: candidates, warnings: [message] };
  }

  const results: AlibabaSupplierMatch[] = [...candidates];
  const warnings: string[] = [];
  const failedIndices: number[] = [];

  if (candidates.length > 1 && execution.client.fetch1688DetailsBatch) {
    const outcomes = await execution.client.fetch1688DetailsBatch(
      candidates.map((c) => c.canonicalUrl || c.productId),
    );
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i]!;
      const outcome = outcomes[i];
      if (outcome?.result) {
        results[i] = enrich1688CandidateWithMiaoshouDetail(
          candidate,
          outcome.result.detail,
          sizeConfig,
        );
      } else {
        failedIndices.push(i);
        const detail = outcome?.error?.message ?? "未知错误";
        warnings.push(`妙手 OpenAPI 补采 1688(${candidate.productId}) 失败：${detail}`);
      }
    }
  } else {
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i]!;
      const target = candidate.canonicalUrl || candidate.productId;
      try {
        const fetched = await execution.client.fetch1688Detail(target);
        results[i] = enrich1688CandidateWithMiaoshouDetail(candidate, fetched.detail, sizeConfig);
      } catch (error) {
        failedIndices.push(i);
        const detail = error instanceof Error ? error.message : String(error);
        warnings.push(`妙手 OpenAPI 补采 1688(${candidate.productId}) 失败：${detail}`);
      }
    }
  }

  if (failedIndices.length > 0 && execution.mode === "auto" && fallbackToBrowser) {
    const toFallback = failedIndices.map((idx) => candidates[idx]!);
    const fallbackResult = await fallbackToBrowser(toFallback);
    for (let j = 0; j < failedIndices.length; j += 1) {
      const targetIdx = failedIndices[j]!;
      if (fallbackResult.items[j]) {
        results[targetIdx] = fallbackResult.items[j]!;
      }
    }
    warnings.push(...fallbackResult.warnings);
  }

  return {
    items: results,
    warnings: Array.from(new Set(warnings)),
  };
}
