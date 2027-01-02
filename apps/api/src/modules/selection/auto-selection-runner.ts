import { parseShoeSales } from "./shoe-supply.js";
import { runSourcingWindow } from "./sourcing-window.js";
import type { SchemaQueryable, SchemaDatabase } from "../../db/schema-db.js";
import {
  applyCategorySearchAnchor,
  computeCandidateRankScore,
  evaluateCandidateHardGates,
  isSuspiciouslyHighCompetitorPrice,
  rankSupplierMatches,
  supplierPreferenceScore,
  resolveSupplierEffectiveCostInputs,
  type VlmComparisonResult,
} from "./auto-selection-rules.js";
import {
  attachActiveSelectionPricingPlans,
  buildSearchCacheKey,
  CHANNEL_SEARCH_CACHE_TTL_MS,
  candidateSelectColumns,
  closeRemainingSourcesAsSkipped,
  deleteSearchCacheKey,
  describeAutoSelectionSource,
  evaluateCandidateFunnel,
  getAutoSelectionRun,
  hydrateSkcPricesFromHistory,
  ingestCompetitorSeeds,
  loadHistoricalSupplierRisk,
  loadShoeTypePriceBand,
  loadStrategyPackForCategory,
  mapCandidateRow,
  readSupplierDetailCacheBatch,
  readUsedAutoSelectionSupplierIds,
  readValidSearchCache,
  SEARCH_CACHE_TTL_MS,
  selectBestForwarderForCandidate,
  syncAutoSelectionProgressTelemetry,
  toSupportedSheinDetailUrl,
  upsertAutoSelectionSourceLog,
  writeSearchCache,
  writeSupplierDetailCache,
  type AutoSelectionCandidateRecord,
  type AutoSelectionCandidateRow,
  type AutoSelectionRunProgress,
  type AutoSelectionRunRecord,
} from "./auto-selection-store.js";
import {
  readSelectionVlmConfig,
  createSelectionVlmReviewer,
  type SelectionVlmReviewer,
} from "./auto-selection-vlm.js";
import {
  CollectionCompetitorImageUnavailableError,
  CollectionDiscoveryAuthError,
  CollectionProfileBusyError,
  type AlibabaSupplierMatch,
  type SelectionCollectionPort,
  type SheinSearchCompetitorItem,
} from "./ports.js";
import {
  autoSelectionStressedMargin,
  evaluateAutoSelectionWithForwarder,
  requestForwarder,
} from "./product-selection.js";
import { resolveStrategyCoreSizes, type CategoryStrategyPack } from "./radar/strategy-packs.js";
import { SelectionRequestError } from "./errors.js";

export interface AutoSelectionRunnerOptions {
  throttleMs?: number;
  keywordThrottleMs?: number;
  sourcingThrottleMs?: number;
  maxConsecutiveSourcingErrors?: number;
  candidateBatchSize?: number;
  vlmReviewer?: SelectionVlmReviewer | null;
}

const DEFAULT_CONSECUTIVE_SOURCING_ERROR_LIMIT = 3;

function resolveSourcingThrottleMs(options: AutoSelectionRunnerOptions): number {
  if (options.sourcingThrottleMs !== undefined) return options.sourcingThrottleMs;
  if (options.throttleMs !== undefined) return options.throttleMs;
  const configured = process.env.AUTO_SELECTION_SOURCING_THROTTLE_MS?.trim();
  const envMs = configured ? Number(configured) : NaN;
  return Number.isFinite(envMs) && envMs >= 0 ? envMs : 5000;
}

function computeJitteredWaitMs(baseMinMs: number, baseMaxMs: number): number {
  return baseMinMs + Math.floor(Math.random() * Math.max(1, baseMaxMs - baseMinMs));
}

async function runDiscoveryForKeywordEntry(
  database: SchemaDatabase,
  run: AutoSelectionRunRecord,
  keywordEntry: AutoSelectionRunRecord["config"]["keywords"][number],
  now: Date,
  collectionService: SelectionCollectionPort,
  strategyPack: CategoryStrategyPack,
  options: {
    keywordThrottleMs: number | undefined;
    throttleMs: number | undefined;
    isRetry?: boolean;
  },
): Promise<"done" | "busy" | "paused"> {
  const timestamp = now.toISOString();
  const channel = keywordEntry.channel ?? "keyword";
  const sourceDesc = describeAutoSelectionSource(keywordEntry);
  const existingLog = run.progress.sourceLogs?.find((l) => l.sourceKey === sourceDesc.sourceKey);
  const isResumingCheckpoint =
    typeof run.progress.currentKeywordPage === "number" &&
    existingLog?.status === "running";
  const startPage = isResumingCheckpoint
    ? run.progress.currentKeywordPage!
    : (keywordEntry.page ?? 1);
  const categoryScope = strategyPack.categoryScope ?? null;
  const effectiveSearchKeyword = channel === "keyword"
    ? applyCategorySearchAnchor(keywordEntry.keyword, categoryScope)
    : keywordEntry.keyword;
  const remainingRunQuota = options.isRetry
    ? Math.max(1, run.config.perKeywordLimit)
    : Math.max(0, run.config.maxCompetitors - run.progress.passedCompetitors);
  const channelTarget = options.isRetry
    ? Math.max(1, run.config.perKeywordLimit)
    : Math.min(
        remainingRunQuota,
        Math.max(1, Math.ceil(run.config.maxCompetitors / Math.max(1, run.config.keywords.length))),
      );
  const maxExtraPages = channel === "new_arrivals" ? 4 : channel !== "keyword" ? 3 : 0;

  let rawFetchedCount = isResumingCheckpoint ? existingLog.rawFetchedCount : 0;
  let pagesFetched = isResumingCheckpoint ? (existingLog.pagesFetched ?? 0) : 0;
  let anyLiveFetch = isResumingCheckpoint ? existingLog.mode === "live" : false;
  let totalDiscovered = isResumingCheckpoint ? existingLog.discoveredCount : 0;
  let totalFilteredOut = isResumingCheckpoint ? existingLog.filteredOutCount : 0;
  let totalPassed = isResumingCheckpoint ? existingLog.passedCount : 0;
  let totalAlreadyKnown = isResumingCheckpoint ? (existingLog.alreadyKnownCount ?? 0) : 0;
  let totalInRunDuplicates = isResumingCheckpoint ? (existingLog.inRunDuplicateCount ?? 0) : 0;
  const totalFilterBreakdown: Record<string, number> = isResumingCheckpoint
    ? { ...(existingLog.filterBreakdown ?? {}) }
    : {};
  let deltaDiscovered = 0;
  let deltaFilteredOut = 0;
  let deltaPassed = 0;
  let currentPage = startPage;
  let backoffStep = 0;

  const runningSourceProgress = syncAutoSelectionProgressTelemetry(
    upsertAutoSelectionSourceLog(run.progress, {
      sourceKey: sourceDesc.sourceKey,
      label: sourceDesc.label,
      sourceType: sourceDesc.sourceType,
      pagesFetched,
      rawFetchedCount,
      discoveredCount: totalDiscovered,
      passedCount: totalPassed,
      filteredOutCount: totalFilteredOut,
      alreadyKnownCount: totalAlreadyKnown,
      inRunDuplicateCount: totalInRunDuplicates,
      ...(Object.keys(totalFilterBreakdown).length > 0 ? { filterBreakdown: totalFilterBreakdown } : {}),
      status: "running",
      updatedAt: timestamp,
    }),
    "running",
    timestamp,
    { currentStage: "discover" },
  );
  await updateRunProgress(database, run.runId, runningSourceProgress, now);
  run.progress = runningSourceProgress;

  try {
    for (let pageAttempt = isResumingCheckpoint ? Math.max(0, startPage - (keywordEntry.page ?? 1)) : 0; pageAttempt <= maxExtraPages; pageAttempt += 1) {
      const cacheKey = buildSearchCacheKey(
        effectiveSearchKeyword,
        run.config.sort,
        run.config.perKeywordLimit,
        {
          channel,
          category: run.config.category,
          page: currentPage,
        },
      );
      let items = (run.config.bypassCache || options.isRetry)
        ? null
        : await readValidSearchCache(database, cacheKey, now);
      if (!items) {
        anyLiveFetch = true;
        const baseWaitMs = options.keywordThrottleMs !== undefined
          ? options.keywordThrottleMs
          : options.throttleMs !== undefined
            ? options.throttleMs
            : computeJitteredWaitMs(4000, 8000);
        const waitMs = backoffStep > 0 && baseWaitMs > 0
          ? Math.min(60_000, baseWaitMs * (2 ** backoffStep))
          : baseWaitMs;
        if (waitMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
        try {
          items = channel !== "keyword"
            ? await collectionService.searchSheinCompetitors!({
                channel,
                category: run.config.category,
                ...(categoryScope?.platformCategoryUrl ? { categoryUrl: categoryScope.platformCategoryUrl } : {}),
                ...(categoryScope?.platformPromoSlug ? { promoSlug: categoryScope.platformPromoSlug } : {}),
                ...(categoryScope?.platformCategoryIds?.[0] ? { categoryId: categoryScope.platformCategoryIds[0] } : {}),
                page: currentPage,
                limit: run.config.perKeywordLimit,
              })
            : await collectionService.searchSheinCompetitors!({
                keyword: effectiveSearchKeyword,
                category: run.config.category,
                sort: run.config.sort,
                limit: run.config.perKeywordLimit,
              });
          backoffStep = 0;
        } catch (fetchErr) {
          if (
            !(fetchErr instanceof CollectionDiscoveryAuthError) &&
            !(fetchErr instanceof CollectionProfileBusyError)
          ) {
            backoffStep = Math.min(3, backoffStep + 1);
          }
          throw fetchErr;
        }
        if (items.length > 0) {
          await writeSearchCache(
            database,
            cacheKey,
            items,
            now,
            channel !== "keyword" ? CHANNEL_SEARCH_CACHE_TTL_MS : SEARCH_CACHE_TTL_MS,
          );
        }
      }

      pagesFetched += 1;
      rawFetchedCount += items.length;

      const snapshotRun: AutoSelectionRunRecord = {
        ...run,
        progress: {
          ...run.progress,
          passedCompetitors: run.progress.passedCompetitors + deltaPassed,
          ...(options.isRetry
            ? {
                config: undefined,
              }
            : {}),
        },
      };
      if (options.isRetry) {
        snapshotRun.config = {
          ...run.config,
          maxCompetitors: run.progress.passedCompetitors + deltaPassed + Math.max(1, run.config.perKeywordLimit),
        };
      }
      const {
        discoveredCount,
        filteredOutCount,
        passedCount,
        alreadyKnownCount,
        inRunDuplicateCount,
        filterBreakdown,
      } = await ingestCompetitorSeeds(
        database,
        snapshotRun,
        items,
        keywordEntry.keyword,
        keywordEntry.rankingType ?? "manual",
        now,
        {
          channel,
          ...(keywordEntry.nicheId ? { nicheId: keywordEntry.nicheId } : {}),
          ...(keywordEntry.nicheMeta ? { nicheMeta: keywordEntry.nicheMeta } : {}),
        },
      );

      totalDiscovered += discoveredCount;
      totalFilteredOut += filteredOutCount;
      totalPassed += passedCount;
      totalAlreadyKnown += alreadyKnownCount;
      totalInRunDuplicates += inRunDuplicateCount;
      deltaDiscovered += discoveredCount;
      deltaFilteredOut += filteredOutCount;
      deltaPassed += passedCount;
      for (const [reasonKey, count] of Object.entries(filterBreakdown)) {
        totalFilterBreakdown[reasonKey] = (totalFilterBreakdown[reasonKey] ?? 0) + count;
      }

      if (
        items.length === 0 ||
        (!options.isRetry && run.progress.passedCompetitors + deltaPassed >= run.config.maxCompetitors) ||
        totalPassed >= channelTarget
      ) {
        break;
      }
      if (
        channel === "new_arrivals" &&
        (alreadyKnownCount >= 8 || (passedCount === 0 && alreadyKnownCount > 0))
      ) {
        break;
      }

      currentPage = channel === "new_arrivals"
        ? currentPage + 1
        : (currentPage >= 10 ? 1 : currentPage + 1);
      if (currentPage > 20) break;
    }

    const doneTs = now.toISOString();
    const baseProgress = { ...run.progress };
    delete baseProgress.currentKeywordPage;
    delete baseProgress.retrySourceKeys;
    const nextRetryKeys = options.isRetry
      ? (run.progress.retrySourceKeys ?? []).filter((k) => k !== sourceDesc.sourceKey)
      : run.progress.retrySourceKeys;
    const nextPassedTotal = run.progress.passedCompetitors + deltaPassed;
    const withLog = upsertAutoSelectionSourceLog(
      {
        ...baseProgress,
        ...(nextRetryKeys && nextRetryKeys.length > 0 ? { retrySourceKeys: nextRetryKeys } : {}),
        keywordIndex: options.isRetry ? run.progress.keywordIndex : run.progress.keywordIndex + 1,
        discoveredCompetitors: run.progress.discoveredCompetitors + deltaDiscovered,
        filteredOutCompetitors: run.progress.filteredOutCompetitors + deltaFilteredOut,
        passedCompetitors: nextPassedTotal,
      },
      {
        sourceKey: sourceDesc.sourceKey,
        label: sourceDesc.label,
        sourceType: sourceDesc.sourceType,
        mode: anyLiveFetch ? "live" : "cache",
        pagesFetched,
        rawFetchedCount,
        discoveredCount: totalDiscovered,
        passedCount: totalPassed,
        filteredOutCount: totalFilteredOut,
        alreadyKnownCount: totalAlreadyKnown,
        inRunDuplicateCount: totalInRunDuplicates,
        ...(Object.keys(totalFilterBreakdown).length > 0 ? { filterBreakdown: totalFilterBreakdown } : {}),
        status: rawFetchedCount === 0 ? "empty" : "ok",
        updatedAt: doneTs,
      },
    );
    if (withLog.retrySourceKeys === undefined) {
      delete withLog.retrySourceKeys;
    }
    let nextProgress = syncAutoSelectionProgressTelemetry(withLog, "running", doneTs);
    if (
      !options.isRetry &&
      nextProgress.passedCompetitors >= run.config.maxCompetitors &&
      nextProgress.keywordIndex < run.config.keywords.length
    ) {
      nextProgress = closeRemainingSourcesAsSkipped(
        nextProgress,
        "已达本批目标数量，跳过剩余来源",
        doneTs,
      );
    }
    await updateRunProgress(database, run.runId, nextProgress, now);
    return "done";
  } catch (error) {
    const errTs = now.toISOString();
    if (error instanceof CollectionDiscoveryAuthError) {
      const pausedWithLog = syncAutoSelectionProgressTelemetry(
        upsertAutoSelectionSourceLog(
          {
            ...run.progress,
            currentKeywordPage: currentPage,
            discoveredCompetitors: run.progress.discoveredCompetitors + deltaDiscovered,
            filteredOutCompetitors: run.progress.filteredOutCompetitors + deltaFilteredOut,
            passedCompetitors: run.progress.passedCompetitors + deltaPassed,
          },
          {
            sourceKey: sourceDesc.sourceKey,
            label: sourceDesc.label,
            sourceType: sourceDesc.sourceType,
            mode: anyLiveFetch ? "live" : "cache",
            pagesFetched,
            rawFetchedCount,
            discoveredCount: totalDiscovered,
            passedCount: totalPassed,
            filteredOutCount: totalFilteredOut,
            alreadyKnownCount: totalAlreadyKnown,
            inRunDuplicateCount: totalInRunDuplicates,
            ...(Object.keys(totalFilterBreakdown).length > 0 ? { filterBreakdown: totalFilterBreakdown } : {}),
            status: "paused",
            errorMessage: error.message.slice(0, 300),
            updatedAt: errTs,
          },
        ),
        "paused_auth",
        errTs,
        { currentStage: "discover", pausePlatform: error.platform },
      );
      await updateRunProgress(database, run.runId, pausedWithLog, now);
      await pauseRunForAuth(database, run.runId, error, now);
      return "paused";
    }
    if (error instanceof CollectionProfileBusyError) {
      const busyProgress = upsertAutoSelectionSourceLog(
        {
          ...run.progress,
          currentKeywordPage: currentPage,
          discoveredCompetitors: run.progress.discoveredCompetitors + deltaDiscovered,
          filteredOutCompetitors: run.progress.filteredOutCompetitors + deltaFilteredOut,
          passedCompetitors: run.progress.passedCompetitors + deltaPassed,
        },
        {
          sourceKey: sourceDesc.sourceKey,
          label: sourceDesc.label,
          sourceType: sourceDesc.sourceType,
          mode: anyLiveFetch ? "live" : "cache",
          pagesFetched,
          rawFetchedCount,
          discoveredCount: totalDiscovered,
          passedCount: totalPassed,
          filteredOutCount: totalFilteredOut,
          alreadyKnownCount: totalAlreadyKnown,
          inRunDuplicateCount: totalInRunDuplicates,
          ...(Object.keys(totalFilterBreakdown).length > 0 ? { filterBreakdown: totalFilterBreakdown } : {}),
          status: "running",
          updatedAt: errTs,
        },
      );
      await updateRunProgress(database, run.runId, busyProgress, now);
      return "busy";
    }
    const message = error instanceof Error ? error.message : "SHEIN discovery failed.";
    await database.execute(
      `UPDATE auto_selection_runs SET error_detail = $1, updated_at = $2 WHERE run_id = $3`,
      [message.slice(0, 500), errTs, run.runId],
    );
    const baseProgress = { ...run.progress };
    delete baseProgress.currentKeywordPage;
    delete baseProgress.retrySourceKeys;
    const nextRetryKeys = options.isRetry
      ? (run.progress.retrySourceKeys ?? []).filter((k) => k !== sourceDesc.sourceKey)
      : run.progress.retrySourceKeys;
    const errorWithLog = upsertAutoSelectionSourceLog(
      {
        ...baseProgress,
        ...(nextRetryKeys && nextRetryKeys.length > 0 ? { retrySourceKeys: nextRetryKeys } : {}),
        keywordIndex: options.isRetry ? run.progress.keywordIndex : run.progress.keywordIndex + 1,
        discoveredCompetitors: run.progress.discoveredCompetitors + deltaDiscovered,
        filteredOutCompetitors: run.progress.filteredOutCompetitors + deltaFilteredOut,
        passedCompetitors: run.progress.passedCompetitors + deltaPassed,
      },
      {
        sourceKey: sourceDesc.sourceKey,
        label: sourceDesc.label,
        sourceType: sourceDesc.sourceType,
        mode: anyLiveFetch ? "live" : "cache",
        pagesFetched,
        rawFetchedCount,
        discoveredCount: totalDiscovered,
        passedCount: totalPassed,
        filteredOutCount: totalFilteredOut,
        alreadyKnownCount: totalAlreadyKnown,
        inRunDuplicateCount: totalInRunDuplicates,
        ...(Object.keys(totalFilterBreakdown).length > 0 ? { filterBreakdown: totalFilterBreakdown } : {}),
        status: "error",
        errorMessage: message.slice(0, 300),
        updatedAt: errTs,
      },
    );
    if (!options.isRetry || nextRetryKeys?.length === 0) {
      delete errorWithLog.retrySourceKeys;
    }
    const nextProgress = syncAutoSelectionProgressTelemetry(errorWithLog, "running", errTs);
    await updateRunProgress(database, run.runId, nextProgress, now);
    return "done";
  }
}

export async function processAutoSelectionRuns(
  database: SchemaDatabase,
  now: Date,
  collectionService: SelectionCollectionPort,
  options: AutoSelectionRunnerOptions = {},
): Promise<boolean> {
  const nextRow = await database.queryOne<{ runId: string }>(
    `
      SELECT run_id AS "runId"
      FROM auto_selection_runs
      WHERE status IN ('running', 'queued')
      ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, created_at ASC
      LIMIT 1
    `,
  );
  if (!nextRow) return false;

  const run = await getAutoSelectionRun(database, nextRow.runId);
  if (!run) return false;

  if (!collectionService.searchSheinCompetitors || !collectionService.search1688ByImage) {
    await markRunFailed(database, run, now, "Collection service discovery endpoints are not configured.");
    return true;
  }

  const timestamp = now.toISOString();
  if (run.status === "queued") {
    const runningProgress = syncAutoSelectionProgressTelemetry(run.progress, "running", timestamp);
    run.progress = runningProgress;
    await database.execute(
      `
        UPDATE auto_selection_runs
        SET status = 'running', started_at = COALESCE(started_at, $1), progress_json = $2, updated_at = $3
        WHERE run_id = $4
      `,
      [timestamp, JSON.stringify(runningProgress), timestamp, run.runId],
    );
  }

  const strategyPack = await loadStrategyPackForCategory(
    database,
    run.category,
    run.config.strategyId,
    run.config.categoryScope,
  );

  // Retry failed/empty sources first when requested
  if (run.progress.retrySourceKeys && run.progress.retrySourceKeys.length > 0) {
    const targetKey = run.progress.retrySourceKeys[0]!;
    const retryEntry = run.config.keywords.find(
      (entry) => describeAutoSelectionSource(entry).sourceKey === targetKey,
    );
    if (retryEntry) {
      const outcome = await runDiscoveryForKeywordEntry(
        database,
        run,
        retryEntry,
        now,
        collectionService,
        strategyPack,
        { keywordThrottleMs: options.keywordThrottleMs, throttleMs: options.throttleMs, isRetry: true },
      );
      if (outcome === "busy") return false;
      return true;
    }
    const cleaned = syncAutoSelectionProgressTelemetry(
      {
        ...run.progress,
        retrySourceKeys: run.progress.retrySourceKeys.slice(1),
      },
      "running",
      timestamp,
    );
    if (cleaned.retrySourceKeys?.length === 0) delete cleaned.retrySourceKeys;
    await updateRunProgress(database, run.runId, cleaned, now);
    return true;
  }

  // Phase A: 频道/关键词发现（目标补足翻页 + 新品高水位增量 + 熔断）+ 第一阶段硬门控
  if (
    run.progress.keywordIndex < run.config.keywords.length &&
    run.progress.passedCompetitors < run.config.maxCompetitors
  ) {
    const keywordEntry = run.config.keywords[run.progress.keywordIndex]!;
    const outcome = await runDiscoveryForKeywordEntry(
      database,
      run,
      keywordEntry,
      now,
      collectionService,
      strategyPack,
      { keywordThrottleMs: options.keywordThrottleMs, throttleMs: options.throttleMs },
    );
    if (outcome === "busy") return false;
    return true;
  }

  // 若已达目标数量提前退出 Phase A，闭合剩余 pending 数据源为 skipped
  if (
    run.progress.passedCompetitors >= run.config.maxCompetitors &&
    (run.progress.sourceLogs ?? []).some((log) => log.status === "pending")
  ) {
    const closedProgress = closeRemainingSourcesAsSkipped(
      run.progress,
      "已达本批目标数量，跳过剩余来源",
      timestamp,
    );
    run.progress = closedProgress;
    await updateRunProgress(database, run.runId, closedProgress, now);
  }

  // Phase B: 对通过第一道门控的竞品跑 1688 以图寻源与利润评估
  const batchLimit = Math.max(1, Math.min(10, options.candidateBatchSize ?? 10));
  const pendingRows = await database.query<AutoSelectionCandidateRow>(
    `
      SELECT ${candidateSelectColumns}
      FROM auto_selection_candidates
      WHERE run_id = $1
        AND filter_status = 'passed'
        AND (category <> 'women_shoes' OR review_status = 'pending')
        AND supplier_matches_json IS NULL
        AND sourcing_error IS NULL
      ORDER BY CASE WHEN rank_signal LIKE 'shoe:%' THEN left(rank_signal, 10) END ASC NULLS LAST, created_at ASC, candidate_id ASC
      LIMIT $2
    `,
    [run.runId, batchLimit],
  );

  if (pendingRows.length > 0) {
    const supplierRisk = await loadHistoricalSupplierRisk(database);
    const resolvedVlmReviewer = options.vlmReviewer !== undefined
      ? options.vlmReviewer
      : (() => {
          const cfg = readSelectionVlmConfig();
          return cfg ? createSelectionVlmReviewer(cfg) : null;
        })();

    let anyAdvanced = false;
    const maxConsecutiveErrors = Math.max(1, options.maxConsecutiveSourcingErrors ?? DEFAULT_CONSECUTIVE_SOURCING_ERROR_LIMIT);
    let stopped = false;
    await runSourcingWindow({
      candidates: pendingRows.map(mapCandidateRow),
      port: collectionService,
      reviewer: resolvedVlmReviewer,
      throttleMs: resolveSourcingThrottleMs(options),
      async isActive() {
        if (stopped) return false;
        const row = await database.queryOne<{ status: string }>(
          "SELECT status FROM auto_selection_runs WHERE run_id = $1",
          [run.runId],
        );
        return !stopped && row?.status === "running";
      },
      async process(candidate, service, reviewer, beforeCommit) {
        const result = await sourceAndEvaluateCandidate(database, run, candidate, now, service, {
          supplierRisk,
          strategyPack,
          vlmReviewer: reviewer,
          maxConsecutiveSourcingErrors: maxConsecutiveErrors,
          beforeCommit,
        });
        if (result.kind === "busy" || result.kind === "paused") {
          stopped = true;
          if (result.kind === "paused") anyAdvanced = true;
          return;
        }
        const completedAt = new Date();
        anyAdvanced = true;
        if (result.kind === "matched") {
          run.progress = syncAutoSelectionProgressTelemetry(
            {
              ...run.progress,
              matchedCandidates: run.progress.matchedCandidates + 1,
              recommendedCount: run.progress.recommendedCount + (result.recommended ? 1 : 0),
              consecutiveSourcingErrors: 0,
              sourcingFailureSource: "",
              consecutiveSourcingErrorCandidateIds: [],
            },
            "running",
            completedAt.toISOString(),
            { currentStage: "evaluate" },
          );
        } else if (result.kind === "failed_sourcing") {
          const previousStreak = result.failureSource === (run.progress.sourcingFailureSource ?? "");
          const nextConsecutive = result.retryableError !== undefined
            ? (previousStreak ? run.progress.consecutiveSourcingErrors ?? 0 : 0) + 1
            : 0;
          run.progress = syncAutoSelectionProgressTelemetry(
            {
              ...run.progress,
              failedSourcingCount: run.progress.failedSourcingCount + 1,
              consecutiveSourcingErrors: nextConsecutive,
              sourcingFailureSource: result.failureSource ?? "",
              consecutiveSourcingErrorCandidateIds: result.retryableError !== undefined
                ? [...(previousStreak ? run.progress.consecutiveSourcingErrorCandidateIds ?? [] : []), candidate.candidateId]
                : [],
            },
            "running",
            completedAt.toISOString(),
            { currentStage: "source_1688" },
          );
        }
        if (result.kind === "failed_sourcing" && result.retryableError !== undefined) {
          const message = result.retryableError;
          await database.transaction(async (tx) => {
            await tx.execute(
              `UPDATE auto_selection_candidates SET sourcing_error = $1, updated_at = $2 WHERE candidate_id = $3`,
              [message.slice(0, 500), completedAt.toISOString(), candidate.candidateId],
            );
            await updateRunProgress(tx, run.runId, run.progress, completedAt);
          });
        } else {
          await updateRunProgress(database, run.runId, run.progress, completedAt);
        }
      },
    });
    return anyAdvanced;
  }

  // 所有关键词与合格竞品都处理完成
  if (run.progress.discoveredCompetitors === 0 && run.errorDetail) {
    await markRunFailed(database, run, now, run.errorDetail);
    return true;
  }
  const finishedAt = now.toISOString();
  const completedProgress = syncAutoSelectionProgressTelemetry(
    run.progress,
    "completed",
    finishedAt,
    { currentStage: null },
  );
  await database.execute(
    `UPDATE auto_selection_runs SET status = 'completed', progress_json = $1, finished_at = $2, updated_at = $3 WHERE run_id = $4`,
    [JSON.stringify(completedProgress), finishedAt, finishedAt, run.runId],
  );
  return true;
}

export async function reSourceAutoSelectionCandidate(
  database: SchemaDatabase,
  candidateId: string,
  now: Date,
  collectionService: SelectionCollectionPort,
  vlmReviewer?: SelectionVlmReviewer | null,
): Promise<AutoSelectionCandidateRecord> {
  if (!collectionService.search1688ByImage) {
    throw new SelectionRequestError(
      "collection_service_unavailable",
      "1688 image search endpoint is not configured.",
      409,
    );
  }
  const row = await database.queryOne<AutoSelectionCandidateRow>(
    `SELECT ${candidateSelectColumns} FROM auto_selection_candidates WHERE candidate_id = $1`,
    [candidateId],
  );
  if (!row) {
    throw new SelectionRequestError("not_found", "The auto selection candidate does not exist.", 404);
  }
  const candidate = mapCandidateRow(row);
  if (candidate.reviewStatus === "promoted") {
    throw new SelectionRequestError("candidate_already_promoted", "Promoted candidates cannot be re-sourced.", 409);
  }
  const run = await getAutoSelectionRun(database, candidate.runId);
  if (!run) {
    throw new SelectionRequestError("not_found", "The parent auto selection run does not exist.", 404);
  }
  const [strategyPack, supplierRisk] = await Promise.all([
    loadStrategyPackForCategory(database, candidate.category, run.config.strategyId, run.config.categoryScope),
    loadHistoricalSupplierRisk(database),
  ]);
  const resolvedVlmReviewer = vlmReviewer !== undefined
    ? vlmReviewer
    : (() => {
        const cfg = readSelectionVlmConfig();
        return cfg ? createSelectionVlmReviewer(cfg) : null;
      })();

  const result = await sourceAndEvaluateCandidate(
    database,
    run,
    candidate,
    now,
    collectionService,
    {
      supplierRisk,
      strategyPack,
      vlmReviewer: resolvedVlmReviewer,
      skipRunPauseOnAuth: true,
    },
  );
  if (result.kind === "auth_error") {
    throw result.error;
  }
  if (result.kind === "busy_error") {
    throw new SelectionRequestError("collection_discovery_conflict", result.error.message, 409);
  }
  const refreshed = await database.queryOne<AutoSelectionCandidateRow>(
    `SELECT ${candidateSelectColumns} FROM auto_selection_candidates WHERE candidate_id = $1`,
    [candidateId],
  );
  const [enriched] = await attachActiveSelectionPricingPlans(database, [mapCandidateRow(refreshed!)]);
  return enriched!;
}

export async function refreshAutoSelectionCandidatePrice(
  database: SchemaDatabase,
  candidateId: string,
  now: Date,
  collectionService: SelectionCollectionPort,
  vlmReviewer?: SelectionVlmReviewer | null,
): Promise<AutoSelectionCandidateRecord> {
  if (!collectionService.searchSheinCompetitors) {
    throw new SelectionRequestError(
      "collection_service_unavailable",
      "SHEIN search endpoint is not configured.",
      409,
    );
  }
  const row = await database.queryOne<AutoSelectionCandidateRow>(
    `SELECT ${candidateSelectColumns} FROM auto_selection_candidates WHERE candidate_id = $1`,
    [candidateId],
  );
  if (!row) {
    throw new SelectionRequestError("not_found", "The auto selection candidate does not exist.", 404);
  }
  const candidate = mapCandidateRow(row);
  if (candidate.reviewStatus === "promoted") {
    throw new SelectionRequestError("candidate_already_promoted", "Promoted candidates cannot be refreshed.", 409);
  }
  const run = await getAutoSelectionRun(database, candidate.runId);
  if (!run) {
    throw new SelectionRequestError("not_found", "The parent auto selection run does not exist.", 404);
  }
  const skc = candidate.competitorProductId.trim();
  const skcCacheKey = `shein:skc:${skc.toLowerCase()}`;
  await deleteSearchCacheKey(database, skcCacheKey);

  const skcItems = await collectionService.searchSheinCompetitors({
    keyword: skc,
    sort: "recommend",
    limit: 3,
    forceCleanSession: true,
  });
  const matched = pickMatchingSheinProductForSkc(skc, candidate.competitorTitle, skcItems, candidate.category === "women_shoes");
  if (!matched || !(matched.priceUsd > 0)) {
    throw new SelectionRequestError(
      "not_found",
      "未能在 SHEIN 美区查到该商品实时售价，请稍后重试或手动修改售价。",
      404,
    );
  }

  const competitorPriceUsd = matched.priceUsd;
  const competitorReviewCount = Math.max(candidate.competitorReviewCount, matched.reviewCount);
  const competitorProductUrl = matched.canonicalUrl || candidate.competitorProductUrl;
  const productRelationId = matched.productRelationId ?? candidate.productRelationId;

  const strategyPack = await loadStrategyPackForCategory(
    database,
    candidate.category,
    run.config.strategyId,
    run.config.categoryScope,
  );
  const activeMatch = candidate.supplierMatches[candidate.selectedSupplierIndex];
  let evaluation = candidate.evaluation;
  let recommended = candidate.recommended;
  let rankScore = candidate.rankScore;
  let aiScore = candidate.aiScore;
  let aiScoreDetail = candidate.aiScoreDetail;

  if (
    activeMatch &&
    candidate.supplierProductUrl &&
    candidate.supplierPriceCny !== null &&
    candidate.weightKg !== null
  ) {
    const forwarder = await requestForwarder(
      database,
      candidate.category === "women_shoes" && run?.config.forwarderId ? { forwarderId: run.config.forwarderId } : candidate.forwarderId ? { forwarderId: candidate.forwarderId } : {},
    );
    evaluation = evaluateAutoSelectionWithForwarder({
      category: candidate.category,
      productCode: candidate.productCode || candidate.supplierProductId || candidate.competitorProductId,
      supplierProductUrl: candidate.supplierProductUrl,
      supplierPriceCny: candidate.supplierPriceCny,
      shippingCostCny: candidate.shippingCostCny ?? 0,
      weightKg: candidate.weightKg,
      competitorProductUrl: toSupportedSheinDetailUrl(competitorProductUrl),
      competitorPriceUsd,
      ...(forwarder?.forwarderId ? { forwarderId: forwarder.forwarderId } : {}),
    }, forwarder);
    const competitorItem = {
      productId: candidate.competitorProductId,
      canonicalUrl: competitorProductUrl,
      title: candidate.competitorTitle,
      priceUsd: competitorPriceUsd,
      reviewCount: competitorReviewCount,
      salesCount: candidate.competitorSalesCount,
      salesText: candidate.competitorSalesText,
      listedAt: candidate.competitorListedAt,
      ...(candidate.sourceKeyword === "channel:bestsellers" ? { channel: "bestsellers" as const } : {}),
      mainImageUrl: candidate.competitorImageUrl,
      isNewArrival: candidate.competitorIsNewArrival,
    };
    rankScore = computeCandidateRankScore({
      evaluation,
      competitor: competitorItem,
      supplier: activeMatch,
      maxMoq: run.config.maxMoq,
      keywordRankingType: candidate.keywordRankingType,
    });
    const resolvedVlm = vlmReviewer !== undefined ? vlmReviewer : null;
    const funnel = await evaluateCandidateFunnel(database, {
      category: candidate.category,
      strategyPack,
      supplierPriceCny: candidate.supplierPriceCny,
      shippingCostCny: candidate.shippingCostCny ?? 0,
      weightKg: candidate.weightKg,
      shoeType: candidate.shoeType ?? "other",
      forwarder,
      evaluation,
      competitor: competitorItem,
      supplier: activeMatch,
      maxMoq: run.config.maxMoq,
      keywordRankingType: candidate.keywordRankingType,
      rankSignal: candidate.rankSignal,
      ...(candidate.aiScoreDetail?.vlm ? { existingVlm: candidate.aiScoreDetail.vlm } : {}),
      vlmReviewer: resolvedVlm,
      enableVlmReview: run.config.enableVlmReview !== false,
      riskReviewRequired: candidate.riskReviewRequired,
      imageDuplicateReviewRequired: candidate.imageDuplicateReviewRequired,
      priceEstimated: false,
      priceSuspect: matched.priceSuspect === true,
      enableSeasonGate: run.config.enableSeasonGate !== false,
      now,
    });
    aiScore = funnel.breakdown.totalScore;
    aiScoreDetail = funnel.breakdown;
    recommended = funnel.recommended;
  }

  const isAnomalous =
    matched.priceSuspect === true ||
    aiScoreDetail?.gateFailures.includes("GATE_PRICE_ANOMALY_REVIEW_REQUIRED") === true;
  if (!isAnomalous && skcItems.length > 0) {
    const band = await loadShoeTypePriceBand(database, candidate.shoeType, candidate.category);
    if (!isSuspiciouslyHighCompetitorPrice(matched.priceUsd, band)) {
      await writeSearchCache(database, skcCacheKey, skcItems, now, SEARCH_CACHE_TTL_MS);
    }
  }

  await database.execute(
    `
      UPDATE auto_selection_candidates
      SET competitor_price_usd = $1, price_estimated = 0,
          competitor_review_count = $2, competitor_product_url = $3,
          product_relation_id = $4, evaluation_json = $5,
          recommended = $6, rank_score = $7, ai_score = $8,
          ai_score_detail_json = $9, updated_at = $10
      WHERE candidate_id = $11
    `,
    [
      competitorPriceUsd,
      competitorReviewCount,
      competitorProductUrl,
      productRelationId,
      evaluation ? JSON.stringify(evaluation) : null,
      recommended ? 1 : 0,
      rankScore,
      aiScore,
      aiScoreDetail ? JSON.stringify(aiScoreDetail) : null,
      now.toISOString(),
      candidateId,
    ],
  );
  const refreshed = await database.queryOne<AutoSelectionCandidateRow>(
    `SELECT ${candidateSelectColumns} FROM auto_selection_candidates WHERE candidate_id = $1`,
    [candidateId],
  );
  const [enriched] = await attachActiveSelectionPricingPlans(database, [mapCandidateRow(refreshed!)]);
  return enriched!;
}

async function sourceAndEvaluateCandidate(
  database: SchemaDatabase,
  run: AutoSelectionRunRecord,
  candidate: AutoSelectionCandidateRecord,
  now: Date,
  collectionService: SelectionCollectionPort,
  context: {
    supplierRisk: Awaited<ReturnType<typeof loadHistoricalSupplierRisk>>;
    strategyPack: CategoryStrategyPack;
    vlmReviewer: SelectionVlmReviewer | null;
    skipRunPauseOnAuth?: boolean;
    beforeCommit?: () => Promise<boolean>;
    maxConsecutiveSourcingErrors?: number;
  },
): Promise<
  | { kind: "matched"; recommended: boolean }
  | { kind: "failed_sourcing"; retryableError?: string; failureSource?: string }
  | { kind: "paused" }
  | { kind: "busy" }
  | { kind: "auth_error"; error: CollectionDiscoveryAuthError }
  | { kind: "busy_error"; error: CollectionProfileBusyError }
> {
  let searching1688 = false;
  try {
    let competitorPriceUsd = candidate.competitorPriceUsd;
    let competitorReviewCount = candidate.competitorReviewCount;
    let competitorProductUrl = candidate.competitorProductUrl;
    let productRelationId = candidate.productRelationId;
    let priceEstimated = candidate.priceEstimated;
    let competitorPriceSuspect = false;

    // 仅对缺失真实售价的候选按需回查，优先使用历史快照/缓存价格
    if (candidate.category !== "women_shoes" && priceEstimated && candidate.competitorProductId) {
      const historyMap = await hydrateSkcPricesFromHistory(database, [candidate.competitorProductId]);
      const historical = historyMap.get(candidate.competitorProductId);
      if (historical) {
        competitorPriceUsd = historical.priceUsd;
        competitorReviewCount = Math.max(competitorReviewCount, historical.reviewCount);
        competitorProductUrl = historical.canonicalUrl || competitorProductUrl;
        productRelationId = historical.productRelationId ?? productRelationId;
        priceEstimated = false;
      } else {
        const skcCacheKey = `shein:skc:${candidate.competitorProductId.trim().toLowerCase()}`;
        let skcItems = await readValidSearchCache(database, skcCacheKey, now);
        let fetchedFreshSkc = false;
        if (!skcItems && collectionService.searchSheinCompetitors) {
          try {
            skcItems = await collectionService.searchSheinCompetitors({
              keyword: candidate.competitorProductId,
              sort: "recommend",
              limit: 3,
            });
            fetchedFreshSkc = true;
          } catch (lookupError) {
            if (
              lookupError instanceof CollectionDiscoveryAuthError ||
              lookupError instanceof CollectionProfileBusyError
            ) {
              throw lookupError;
            }
            skcItems = [];
          }
        }
        const matched = pickMatchingSheinProductForSkc(
          candidate.competitorProductId,
          candidate.competitorTitle,
          skcItems ?? [], false,
        );
        if (matched && matched.priceUsd > 0) {
          competitorPriceUsd = matched.priceUsd;
          competitorReviewCount = matched.reviewCount;
          competitorProductUrl = matched.canonicalUrl || competitorProductUrl;
          productRelationId = matched.productRelationId ?? productRelationId;
          priceEstimated = false;
          competitorPriceSuspect = matched.priceSuspect === true;
        }
        if (fetchedFreshSkc && skcItems && skcItems.length > 0) {
          const band = await loadShoeTypePriceBand(database, candidate.shoeType, candidate.category);
          const suspicious =
            matched !== null &&
            (matched.priceSuspect === true || isSuspiciouslyHighCompetitorPrice(matched.priceUsd, band));
          if (suspicious) {
            await deleteSearchCacheKey(database, skcCacheKey);
          } else {
            await writeSearchCache(database, skcCacheKey, skcItems, now, SEARCH_CACHE_TTL_MS);
          }
        }
      }
    }

    const coreSizes = resolveStrategyCoreSizes(context.strategyPack);
    const sizeConfig = {
      coreSizes,
      ...(context.strategyPack.coreSizeTemplate?.pattern
        ? { sizePattern: context.strategyPack.coreSizeTemplate.pattern }
        : {}),
    };
    searching1688 = true;
    const matches = await collectionService.search1688ByImage!({
      imageUrl: candidate.competitorImageUrl,
      limit: run.config.imageSearchLimit,
      ...(collectionService.enrich1688Suppliers ? { enrichDetails: false } : {}),
      sizeConfig,
      ...(run.config.bypassCache ? { bypassCache: true } : {}),
    });

    searching1688 = false;
    if (candidate.category === "women_shoes") {
      for (const item of matches) item.shoeSales = parseShoeSales(item.salesRaw ?? item.salesHint);
    }

    // 检查搜图直出场景中可能已带的 1688 详情风控告警
    const searchAuthBlocked = matches.find((m) => m.detailAuthBlocked);
    if (searchAuthBlocked) {
      const warningMsg = searchAuthBlocked.warnings?.[0]
        ?? "1688 详情页触发登录或滑块验证码风控，请先完成人工过码验证。";
      throw new CollectionDiscoveryAuthError(
        "1688",
        searchAuthBlocked.authRecoveryUrl ?? searchAuthBlocked.canonicalUrl,
        warningMsg,
      );
    }

    const usedSuppliers = await readUsedAutoSelectionSupplierIds(database, candidate.candidateId, matches.map(({ productId }) => productId));
    // 命中本地/数据库按 supplierProductId 缓存的 1688 详情（避免重复打开详情页）
    if (!run.config.bypassCache) {
      const cachedDetails = await readSupplierDetailCacheBatch(
        database,
        matches.map((m) => m.productId),
        now,
      );
      for (let idx = 0; idx < matches.length; idx += 1) {
        const m = matches[idx]!;
        const cached = cachedDetails.get(m.productId);
        if (!cached) continue;
        const availableSizes = cached.availableSizes.length > 0 ? cached.availableSizes : m.availableSizes;
        const missingSizes = coreSizes.filter((core) =>
          !availableSizes.some((s) => s.toUpperCase().includes(core.toUpperCase())),
        );
        matches[idx] = {
          ...m,
          shippingCostCny: cached.shippingCostCny !== null ? cached.shippingCostCny : m.shippingCostCny,
          weightKg: m.weightKg ?? cached.weightKg,
          ...(cached.packageDimensionsCm && !m.packageDimensionsCm
            ? { packageDimensionsCm: cached.packageDimensionsCm } : {}),
          moq: m.moq ?? cached.moq,
          availableSizes,
          coreSizeCoverage: {
            covered: coreSizes.length - missingSizes.length,
            total: coreSizes.length,
            missingSizes: missingSizes.map((s) => (/^\d+$/.test(s) ? `CN${s}` : s)),
          },
        };
      }
    }

    const rankedIndices = rankSupplierMatches(
      matches,
      run.config.maxMoq,
      context.supplierRisk.deprioritized,
    ).filter((index) => {
      const { productId } = matches[index]!;
      return matches[index]?.shoeSales?.status !== "reject" && !usedSuppliers.has(productId) && !context.supplierRisk.blocked.has(productId);
    });
    if (rankedIndices.length === 0) {
      if (context.beforeCommit && !await context.beforeCommit()) return { kind: "busy" };
      await database.execute(
        `
          UPDATE auto_selection_candidates
          SET supplier_matches_json = CASE WHEN supplier_product_id IS NULL THEN $9 ELSE supplier_matches_json END,
              sourcing_error = $8, recommended = CASE WHEN $8 = 'no_1688_matches' THEN recommended ELSE 0 END,
              competitor_price_usd = $1, price_estimated = $2,
              competitor_review_count = $3, competitor_product_url = $4,
              product_relation_id = $5, updated_at = $6
          WHERE candidate_id = $7
        `,
        [
          competitorPriceUsd,
          priceEstimated ? 1 : 0,
          competitorReviewCount,
          competitorProductUrl,
          productRelationId,
          now.toISOString(),
          candidate.candidateId,
          usedSuppliers.size > 0 ? "匹配货源已用于其他候选或已入选商品"
            : matches.some(m => m.shoeSales?.status === "reject") ? "货源成交不足30双或不可用"
            : matches.length > 0 ? "匹配货源已被禁用" : "no_1688_matches",
          JSON.stringify(matches.filter(m => m.shoeSales?.status === "reject")),
        ],
      );
      return { kind: "failed_sourcing" };
    }

    const competitorItem: SheinSearchCompetitorItem = {
      productId: candidate.competitorProductId,
      canonicalUrl: competitorProductUrl,
      title: candidate.competitorTitle,
      priceUsd: competitorPriceUsd,
      reviewCount: competitorReviewCount,
      salesCount: candidate.competitorSalesCount,
      salesText: candidate.competitorSalesText,
      listedAt: candidate.competitorListedAt,
      ...(candidate.sourceKeyword === "channel:bestsellers" ? { channel: "bestsellers" } : {}),
      mainImageUrl: candidate.competitorImageUrl,
      isNewArrival: candidate.competitorIsNewArrival,
    };

    // 先做本地硬门槛预检 + VLM 视觉初筛（仅对通过视觉匹配的 Top 1~2 供货商抓取 1688 详情页）
    let visualChecks = 0;
    const vlmBySupplierIdx = new Map<number, VlmComparisonResult>();
    const preMatchedIndices: number[] = [];
    const mismatchFallbackIndices: number[] = [];
    const unverifiedIndices: number[] = [];
    const hardGateFallbackIndices: number[] = [];

    for (const candidateIdx of rankedIndices) {
      const supplierMatch = matches[candidateIdx]!;
      const supplierCost = resolveSupplierEffectiveCostInputs(
        supplierMatch,
        candidate.competitorTitle,
        context.strategyPack,
      );
      const selectedForwarder = await selectBestForwarderForCandidate(database, {
        category: candidate.category,
        competitorPriceUsd,
        supplierPriceCny: supplierCost.supplierPriceCny,
        shippingCostCny: supplierCost.shippingCostCny,
        weightKg: supplierCost.weightKg,
        lockedForwarderId: run.config.forwarderId ?? null,
      });
      const candidateEval = evaluateAutoSelectionWithForwarder({
        category: candidate.category,
        productCode: supplierMatch.productId,
        supplierProductUrl: supplierMatch.canonicalUrl,
        supplierPriceCny: supplierCost.supplierPriceCny,
        shippingCostCny: supplierCost.shippingCostCny,
        weightKg: supplierCost.weightKg,
        competitorProductUrl: toSupportedSheinDetailUrl(competitorProductUrl),
        competitorPriceUsd,
        ...(selectedForwarder?.forwarderId ? { forwarderId: selectedForwarder.forwarderId } : {}),
      }, selectedForwarder);

      const stressedMargin = autoSelectionStressedMargin(candidateEval);
      const preGate = evaluateCandidateHardGates({
        evaluation: candidateEval,
        stressedMargin10Pct: stressedMargin,
        competitorTitle: candidate.competitorTitle,
        supplier: supplierMatch,
        maxMoq: run.config.maxMoq,
        strategyPack: context.strategyPack,
        enableSeasonGate: run.config.enableSeasonGate !== false,
        now,
      });

      const canVerifyCost = collectionService.enrich1688Suppliers &&
        (supplierCost.weightEstimated || supplierCost.shippingEstimated) &&
        preGate.failures.every((failure) => failure === "GATE_MARGIN" || failure === "GATE_PRICE_RESILIENCE") &&
        !candidateEval.recommendation.failedChecks.includes("purchase_price");
      if (!preGate.passed && !canVerifyCost) {
        vlmBySupplierIdx.set(candidateIdx, { status: "skipped_hard_gate" });
        hardGateFallbackIndices.push(candidateIdx);
        continue;
      }
      if (run.config.enableVlmReview === false) {
        vlmBySupplierIdx.set(candidateIdx, { status: "skipped_disabled" });
        preMatchedIndices.push(candidateIdx);
        if (preMatchedIndices.length >= 2) break;
        continue;
      }
      if (!context.vlmReviewer) {
        vlmBySupplierIdx.set(candidateIdx, { status: "skipped_unconfigured" });
        preMatchedIndices.push(candidateIdx);
        if (preMatchedIndices.length >= 2) break;
        continue;
      }

      if (visualChecks >= 3) break;
      visualChecks += 1;
      const vlmResult = await context.vlmReviewer.compare({
        category: candidate.category,
        competitorTitle: competitorItem.title,
        competitorPriceUsd: competitorItem.priceUsd,
        competitorImageUrl: competitorItem.mainImageUrl,
        supplierTitle: supplierMatch.title,
        supplierImageUrl: supplierMatch.mainImageUrl,
      });
      vlmBySupplierIdx.set(candidateIdx, vlmResult);
      if (candidate.category === "women_shoes") supplierMatch.shoeVlm = vlmResult;
      if (vlmResult.status !== "completed") {
        unverifiedIndices.push(candidateIdx);
        continue;
      }
      if (candidate.category === "women_shoes" && vlmResult.matchLevel === "close_variant") {
        unverifiedIndices.push(candidateIdx);
        continue;
      }
      if (vlmResult.matchLevel === "mismatch" || vlmResult.ipRisk === "high" || vlmResult.visualQuality === "poor") {
        mismatchFallbackIndices.push(candidateIdx);
        continue;
      }
      preMatchedIndices.push(candidateIdx);
      if (preMatchedIndices.length >= 2) {
        break;
      }
    }

    const reviewableIndices = preMatchedIndices.length > 0 ? preMatchedIndices : unverifiedIndices;
    const candidatesToEvaluate = reviewableIndices.length > 0
      ? reviewableIndices.slice(0, 2)
      : [mismatchFallbackIndices.at(-1) ?? hardGateFallbackIndices[0] ?? rankedIndices[0]!];

    // 仅对通过视觉初筛的 Top 1~2 供货商补采 1688 详情页（跳过硬门槛已失败款与视觉错款）
    if (reviewableIndices.length > 0 && collectionService.enrich1688Suppliers) {
      const indicesNeedingDetail = candidatesToEvaluate.filter((idx) => {
        const m = matches[idx]!;
        return m.weightKg === null || m.shippingCostCny === null || m.moq === null ||
          (coreSizes.length > 0 && m.availableSizes.length === 0) ||
          (candidate.category === "women_bags" && !m.packageDimensionsCm);
      });
      if (indicesNeedingDetail.length > 0) {
        const enrichRes = await collectionService.enrich1688Suppliers({
          candidates: indicesNeedingDetail.map((idx) => matches[idx]!),
          sizeConfig,
          ...(run.config.bypassCache ? { bypassCache: true } : {}),
        });
        const blockedItem = enrichRes.items.find((item) => item.detailAuthBlocked);
        const captchaWarning = enrichRes.warnings.find((w) => /风控|验证|登录|captcha/i.test(w));
        if (blockedItem || captchaWarning) {
          const warningMsg = blockedItem?.warnings?.[0]
            ?? captchaWarning
            ?? "1688 详情页触发验证码或登录风控，未能获取真实运费/重量/尺码";
          throw new CollectionDiscoveryAuthError(
            "1688",
            blockedItem?.authRecoveryUrl ?? blockedItem?.canonicalUrl ?? null,
            warningMsg,
          );
        }
        for (let i = 0; i < indicesNeedingDetail.length; i += 1) {
          const idx = indicesNeedingDetail[i]!;
          const enrichedItem = enrichRes.items[i];
          if (enrichedItem && enrichedItem.productId === matches[idx]?.productId) {
            matches[idx] = { ...matches[idx]!, ...enrichedItem };
            await writeSupplierDetailCache(database, enrichedItem, now);
          }
        }
      }
    }

    let bestResult: {
      index: number;
      match: AlibabaSupplierMatch;
      resolved: ReturnType<typeof resolveSupplierEffectiveCostInputs>;
      forwarder: Awaited<ReturnType<typeof selectBestForwarderForCandidate>>;
      evaluation: ReturnType<typeof evaluateAutoSelectionWithForwarder>;
      funnel: Awaited<ReturnType<typeof evaluateCandidateFunnel>>;
      rankScore: number;
    } | null = null;

    for (const candidateIdx of candidatesToEvaluate) {
      const supplierMatch = matches[candidateIdx]!;
      const supplierCost = resolveSupplierEffectiveCostInputs(
        supplierMatch,
        candidate.competitorTitle,
        context.strategyPack,
      );
      const selectedForwarder = await selectBestForwarderForCandidate(database, {
        category: candidate.category,
        competitorPriceUsd,
        supplierPriceCny: supplierCost.supplierPriceCny,
        shippingCostCny: supplierCost.shippingCostCny,
        weightKg: supplierCost.weightKg,
        lockedForwarderId: run.config.forwarderId ?? null,
      });
      const candidateEval = evaluateAutoSelectionWithForwarder({
        category: candidate.category,
        productCode: supplierMatch.productId,
        supplierProductUrl: supplierMatch.canonicalUrl,
        supplierPriceCny: supplierCost.supplierPriceCny,
        shippingCostCny: supplierCost.shippingCostCny,
        weightKg: supplierCost.weightKg,
        competitorProductUrl: toSupportedSheinDetailUrl(competitorProductUrl),
        competitorPriceUsd,
        ...(selectedForwarder?.forwarderId ? { forwarderId: selectedForwarder.forwarderId } : {}),
      }, selectedForwarder);
      const candidateFunnel = await evaluateCandidateFunnel(database, {
        category: candidate.category,
        strategyPack: context.strategyPack,
        supplierPriceCny: supplierCost.supplierPriceCny,
        shippingCostCny: supplierCost.shippingCostCny,
        weightKg: supplierCost.weightKg,
        shoeType: supplierCost.shoeType,
        forwarder: selectedForwarder,
        evaluation: candidateEval,
        competitor: competitorItem,
        supplier: supplierMatch,
        maxMoq: run.config.maxMoq,
        keywordRankingType: candidate.keywordRankingType,
        rankSignal: candidate.rankSignal,
        riskReviewRequired: candidate.riskReviewRequired,
        imageDuplicateReviewRequired: candidate.imageDuplicateReviewRequired,
        priceEstimated,
        priceSuspect: competitorPriceSuspect,
        enableVlmReview: run.config.enableVlmReview !== false,
        enableSeasonGate: run.config.enableSeasonGate !== false,
        vlmReviewer: context.vlmReviewer,
        ...(vlmBySupplierIdx.has(candidateIdx) ? { existingVlm: vlmBySupplierIdx.get(candidateIdx)! } : {}),
        now,
      });
      const rankScore = computeCandidateRankScore({
        evaluation: candidateEval,
        competitor: competitorItem,
        supplier: supplierMatch,
        maxMoq: run.config.maxMoq,
        keywordRankingType: candidate.keywordRankingType,
      });

      const current = {
        index: candidateIdx,
        match: supplierMatch,
        resolved: supplierCost,
        forwarder: selectedForwarder,
        evaluation: candidateEval,
        funnel: candidateFunnel,
        rankScore,
      };
      if (!bestResult || (current.funnel.recommended && !bestResult.funnel.recommended)) {
        bestResult = current;
        continue;
      }
      if (current.funnel.recommended !== bestResult.funnel.recommended) continue;

      if (candidate.category === "women_shoes") {
        const priority = (match: AlibabaSupplierMatch) => match.shoeSales?.status === "priority" ? 2 : match.shoeSales?.status === "pass" ? 1 : 0;
        const delta = priority(current.match) - priority(bestResult.match);
        if (delta > 0) bestResult = current;
        if (delta !== 0) continue;
      }
      const cost = current.evaluation.calculations.totalCostCny;
      const bestCost = bestResult.evaluation.calculations.totalCostCny;
      const lowestCost = Math.min(cost, bestCost);
      const score = supplierPreferenceScore(cost, lowestCost, current.funnel.breakdown.totalScore);
      const bestScore = supplierPreferenceScore(bestCost, lowestCost, bestResult.funnel.breakdown.totalScore);
      if (score > bestScore || (score === bestScore && current.rankScore > bestResult.rankScore)) {
        bestResult = current;
      }
    }

    const winner = bestResult!;
    const recommended = winner.funnel.recommended;

    if (context.beforeCommit && !await context.beforeCommit()) return { kind: "busy" };
    const persisted = await database.transaction(async (tx) => {
      if (recommended) {
        await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`auto-selection-supplier:${winner.match.productId}`]);
        const used = await readUsedAutoSelectionSupplierIds(tx, candidate.candidateId, [winner.match.productId]);
        if (used.size) {
          await tx.execute(`
            UPDATE auto_selection_candidates
            SET sourcing_error = $1, recommended = 0, updated_at = $2 WHERE candidate_id = $3
          `, ["匹配货源已用于其他候选或已入选商品", now.toISOString(), candidate.candidateId]);
          return false;
        }
      }
      await tx.execute(
        `
          UPDATE auto_selection_candidates
          SET supplier_matches_json = $1, selected_supplier_index = $2,
              supplier_product_id = $3, supplier_product_url = $4,
              supplier_price_cny = $5, shipping_cost_cny = $6, shipping_estimated = $7,
              weight_kg = $8, weight_estimated = $9, moq = $10,
              core_size_coverage_json = $11, shoe_type = $12,
              product_code = $13, forwarder_id = $14, evaluation_json = $15,
              recommended = $16, rank_score = $17, ai_score = $18, ai_score_detail_json = $19,
              first_evaluation_json = CASE WHEN ai_score IS NULL THEN COALESCE(first_evaluation_json, $27) ELSE first_evaluation_json END,
              competitor_price_usd = $20, price_estimated = $21,
              competitor_review_count = $22, competitor_product_url = $23,
              product_relation_id = $24, sourcing_error = NULL, updated_at = $25
          WHERE candidate_id = $26
        `,
        [
          JSON.stringify(matches),
          winner.index,
          winner.match.productId,
          winner.match.canonicalUrl,
          winner.resolved.supplierPriceCny,
          winner.resolved.shippingCostCny,
          winner.resolved.shippingEstimated ? 1 : 0,
          winner.resolved.weightKg,
          winner.resolved.weightEstimated ? 1 : 0,
          winner.match.moq,
          JSON.stringify(winner.match.coreSizeCoverage),
          winner.resolved.shoeType,
          winner.match.productId,
          winner.forwarder?.forwarderId ?? null,
          JSON.stringify(winner.evaluation),
          recommended ? 1 : 0,
          winner.rankScore,
          winner.funnel.breakdown.totalScore,
          JSON.stringify(winner.funnel.breakdown),
          competitorPriceUsd,
          priceEstimated ? 1 : 0,
          competitorReviewCount,
          competitorProductUrl,
          productRelationId,
          now.toISOString(),
          candidate.candidateId,
          JSON.stringify({
            evaluatedAt: now.toISOString(),
            strategyId: context.strategyPack.id,
            maxMoq: run.config.maxMoq,
            supplierProductId: winner.match.productId,
            recommended,
            evaluation: winner.evaluation,
            score: winner.funnel.breakdown,
          }),
        ],
      );
      return true;
    });
    if (!persisted) return { kind: "failed_sourcing" };
    return { kind: "matched", recommended };
  } catch (error) {
    if (context.beforeCommit && !await context.beforeCommit()) return { kind: "busy" };
    if (error instanceof CollectionDiscoveryAuthError) {
      if (context.skipRunPauseOnAuth) {
        return { kind: "auth_error", error };
      }
      const nextRuntimeWarnings = Array.from(
        new Set([...(run.progress.runtimeWarnings ?? []), error.message]),
      );
      const pausedProgress = syncAutoSelectionProgressTelemetry(
        { ...run.progress, runtimeWarnings: nextRuntimeWarnings },
        "paused_auth",
        now.toISOString(),
        { currentStage: "source_1688", pausePlatform: error.platform },
      );
      await pauseRunForAuth(database, run.runId, error, now, pausedProgress);
      return { kind: "paused" };
    }
    if (error instanceof CollectionProfileBusyError) {
      if (context.skipRunPauseOnAuth) {
        return { kind: "busy_error", error };
      }
      return { kind: "busy" };
    }
    const imageUnavailable = error instanceof CollectionCompetitorImageUnavailableError;
    const failureSource = imageUnavailable ? candidate.sourceKeyword : "";
    const message = error instanceof Error ? error.message : "1688 image search failed.";
    const limit = context.maxConsecutiveSourcingErrors ?? DEFAULT_CONSECUTIVE_SOURCING_ERROR_LIMIT;
    const retryable = (searching1688 || imageUnavailable) && !context.skipRunPauseOnAuth;
    const previousStreak = failureSource === (run.progress.sourcingFailureSource ?? "");
    const nextConsecutive = (previousStreak ? run.progress.consecutiveSourcingErrors ?? 0 : 0) + 1;
    if (retryable && nextConsecutive >= limit) {
      const failure = imageUnavailable ? "同一来源的竞品图片无法下载" : "1688 以图寻源接口异常";
      const pauseReason = `${failure}连续发生 ${nextConsecutive} 次，已熔断暂停。最近异常：${message.slice(0, 500)}。请排查后恢复运行。`;
      const nextRuntimeWarnings = Array.from(
        new Set([...(run.progress.runtimeWarnings ?? []), pauseReason]),
      );
      const pausedProgress = syncAutoSelectionProgressTelemetry(
        {
          ...run.progress,
          consecutiveSourcingErrors: nextConsecutive,
          sourcingFailureSource: failureSource,
          runtimeWarnings: nextRuntimeWarnings,
        },
        "paused_auth",
        now.toISOString(),
        { currentStage: "source_1688", pausePlatform: "1688" },
      );
      await pauseRunForAuth(
        database,
        run.runId,
        new CollectionDiscoveryAuthError("1688", null, pauseReason),
        now,
        pausedProgress,
      );
      return { kind: "paused" };
    }
    if (retryable) {
      return { kind: "failed_sourcing", retryableError: message, failureSource };
    }
    await database.execute(
      `UPDATE auto_selection_candidates SET sourcing_error = $1, updated_at = $2 WHERE candidate_id = $3`,
      [message.slice(0, 500), now.toISOString(), candidate.candidateId],
    );
    return { kind: "failed_sourcing" };
  }
}

async function updateRunProgress(
  database: SchemaQueryable,
  runId: string,
  progress: AutoSelectionRunProgress,
  now: Date,
): Promise<void> {
  await database.execute(
    `UPDATE auto_selection_runs SET progress_json = $1, updated_at = $2 WHERE run_id = $3`,
    [JSON.stringify(progress), now.toISOString(), runId],
  );
}

async function pauseRunForAuth(
  database: SchemaDatabase,
  runId: string,
  error: CollectionDiscoveryAuthError,
  now: Date,
  progress?: AutoSelectionRunProgress,
): Promise<void> {
  await database.execute(
    `
      UPDATE auto_selection_runs
      SET status = 'paused_auth', pause_platform = $1, pause_reason = $2,
          pause_recovery_url = $3, updated_at = $4, progress_json = COALESCE($6, progress_json)
      WHERE run_id = $5 AND status = 'running'
    `,
    [error.platform, error.message, error.recoveryUrl, now.toISOString(), runId, progress ? JSON.stringify(progress) : null],
  );
}

async function markRunFailed(
  database: SchemaDatabase,
  run: AutoSelectionRunRecord,
  now: Date,
  detail: string,
): Promise<void> {
  const ts = now.toISOString();
  const failedProgress = syncAutoSelectionProgressTelemetry(
    run.progress,
    "failed",
    ts,
    { errorDetail: detail },
  );
  await database.execute(
    `
      UPDATE auto_selection_runs
      SET status = 'failed', error_detail = $1, progress_json = $2, finished_at = $3, updated_at = $4
      WHERE run_id = $5
    `,
    [detail, JSON.stringify(failedProgress), ts, ts, run.runId],
  );
}

export function pickMatchingSheinProductForSkc(
  skc: string,
  title: string,
  items: readonly SheinSearchCompetitorItem[],
  strict = true,
): SheinSearchCompetitorItem | null {
  if (items.length === 0) return null;
  const normalizedSkc = skc.trim().toLowerCase();
  if (strict && !normalizedSkc) return null;
  const exact = items.find((item) => {
    const goodsSn = item.goodsSn?.trim().toLowerCase();
    if (strict && goodsSn && !/^\d+$/.test(normalizedSkc)) return goodsSn === normalizedSkc;
    return goodsSn === normalizedSkc || item.productId.trim().toLowerCase() === normalizedSkc;
  });
  if (exact || strict) return exact ?? null;
  if (items.length === 1) return items[0]!;

  const tokenize = (text: string) =>
    new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9\u4e00-\u9fff]+/i)
        .filter((w) => w.length >= 3),
    );
  const targetTokens = tokenize(title);
  if (targetTokens.size === 0) return items[0]!;

  let bestItem: SheinSearchCompetitorItem = items[0]!;
  let bestScore = 0;
  for (const item of items) {
    const candidateTokens = tokenize(item.title);
    let overlap = 0;
    for (const token of targetTokens) {
      if (candidateTokens.has(token)) overlap += 1;
    }
    if (overlap > bestScore) {
      bestScore = overlap;
      bestItem = item;
    }
  }
  return bestItem;
}
