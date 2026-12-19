import type { AsyncServiceDatabase } from "@commerce/service-runtime";
import {
  applyCategorySearchAnchor,
  computeCandidateRankScore,
  rankSupplierMatches,
  resolveSupplierEffectiveCostInputs,
} from "./auto-selection-rules.js";
import {
  buildSearchCacheKey,
  CHANNEL_SEARCH_CACHE_TTL_MS,
  candidateSelectColumns,
  describeAutoSelectionSource,
  evaluateCandidateFunnel,
  getAutoSelectionRun,
  ingestCompetitorSeeds,
  loadHistoricallyBlockedSupplierIds,
  loadStrategyPackForCategory,
  mapCandidateRow,
  readValidSearchCache,
  SEARCH_CACHE_TTL_MS,
  selectBestForwarderForCandidate,
  syncAutoSelectionProgressTelemetry,
  toSupportedSheinDetailUrl,
  upsertAutoSelectionSourceLog,
  writeSearchCache,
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
  CollectionDiscoveryAuthError,
  CollectionProfileBusyError,
  type CollectionServiceClient,
  type SheinSearchCompetitorItem,
} from "./collection-service-client.js";
import { evaluateWithForwarder, requestForwarder } from "./product-selection.js";

export interface AutoSelectionRunnerOptions {
  throttleMs?: number;
  keywordThrottleMs?: number;
  vlmReviewer?: SelectionVlmReviewer | null;
}

export async function processAutoSelectionRuns(
  database: AsyncServiceDatabase,
  now: Date,
  collectionService: CollectionServiceClient,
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

  const throttleMs = options.throttleMs ?? 2000;
  const keywordThrottleMs = options.keywordThrottleMs ?? options.throttleMs ?? 20_000;

  // Phase A: 频道/关键词发现（目标补足翻页 + 新品高水位增量 + 熔断）+ 第一阶段硬门控
  if (
    run.progress.keywordIndex < run.config.keywords.length &&
    run.progress.passedCompetitors < run.config.maxCompetitors
  ) {
    const keywordEntry = run.config.keywords[run.progress.keywordIndex]!;
    const channel = keywordEntry.channel ?? "keyword";
    const sourceDesc = describeAutoSelectionSource(keywordEntry);
    const startPage = keywordEntry.page ?? 1;
    const strategyPack = await loadStrategyPackForCategory(database, run.category);
    const categoryScope = strategyPack.categoryScope ?? null;
    const effectiveSearchKeyword = channel === "keyword"
      ? applyCategorySearchAnchor(keywordEntry.keyword, categoryScope)
      : keywordEntry.keyword;
    const remainingRunQuota = Math.max(0, run.config.maxCompetitors - run.progress.passedCompetitors);
    const channelTarget = Math.min(
      remainingRunQuota,
      Math.max(1, Math.ceil(run.config.maxCompetitors / Math.max(1, run.config.keywords.length))),
    );
    const maxExtraPages = channel === "new_arrivals" ? 4 : channel !== "keyword" ? 3 : 0;

    let rawFetchedCount = 0;
    let pagesFetched = 0;
    let anyLiveFetch = false;
    let totalDiscovered = 0;
    let totalFilteredOut = 0;
    let totalPassed = 0;
    let totalAlreadyKnown = 0;
    const totalFilterBreakdown: Record<string, number> = {};
    let currentPage = startPage;

    const runningSourceProgress = syncAutoSelectionProgressTelemetry(
      upsertAutoSelectionSourceLog(run.progress, {
        sourceKey: sourceDesc.sourceKey,
        label: sourceDesc.label,
        sourceType: sourceDesc.sourceType,
        pagesFetched: 0,
        rawFetchedCount: 0,
        discoveredCount: 0,
        passedCount: 0,
        filteredOutCount: 0,
        alreadyKnownCount: 0,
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
      for (let pageAttempt = 0; pageAttempt <= maxExtraPages; pageAttempt += 1) {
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
        let items = run.config.bypassCache
          ? null
          : await readValidSearchCache(database, cacheKey, now);
        if (!items) {
          anyLiveFetch = true;
          if (keywordThrottleMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, keywordThrottleMs));
          }
          items = channel !== "keyword"
            ? await collectionService.searchSheinCompetitors({
                channel,
                category: run.config.category,
                ...(categoryScope?.platformCategoryUrl ? { categoryUrl: categoryScope.platformCategoryUrl } : {}),
                ...(categoryScope?.platformPromoSlug ? { promoSlug: categoryScope.platformPromoSlug } : {}),
                ...(categoryScope?.platformCategoryIds?.[0] ? { categoryId: categoryScope.platformCategoryIds[0] } : {}),
                page: currentPage,
                limit: run.config.perKeywordLimit,
              })
            : await collectionService.searchSheinCompetitors({
                keyword: effectiveSearchKeyword,
                sort: run.config.sort,
                limit: run.config.perKeywordLimit,
              });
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
            passedCompetitors: run.progress.passedCompetitors + totalPassed,
          },
        };
        const {
          discoveredCount,
          filteredOutCount,
          passedCount,
          alreadyKnownCount,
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
        for (const [reasonKey, count] of Object.entries(filterBreakdown)) {
          totalFilterBreakdown[reasonKey] = (totalFilterBreakdown[reasonKey] ?? 0) + count;
        }

        if (
          items.length === 0 ||
          run.progress.passedCompetitors + totalPassed >= run.config.maxCompetitors ||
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
      const withLog = upsertAutoSelectionSourceLog(
        {
          ...run.progress,
          keywordIndex: run.progress.keywordIndex + 1,
          discoveredCompetitors: run.progress.discoveredCompetitors + totalDiscovered,
          filteredOutCompetitors: run.progress.filteredOutCompetitors + totalFilteredOut,
          passedCompetitors: run.progress.passedCompetitors + totalPassed,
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
          ...(Object.keys(totalFilterBreakdown).length > 0 ? { filterBreakdown: totalFilterBreakdown } : {}),
          status: rawFetchedCount === 0 ? "empty" : "ok",
          updatedAt: doneTs,
        },
      );
      const nextProgress = syncAutoSelectionProgressTelemetry(withLog, "running", doneTs);
      await updateRunProgress(database, run.runId, nextProgress, now);
      return true;
    } catch (error) {
      const errTs = now.toISOString();
      if (error instanceof CollectionDiscoveryAuthError) {
        const pausedWithLog = syncAutoSelectionProgressTelemetry(
          upsertAutoSelectionSourceLog(
            {
              ...run.progress,
              discoveredCompetitors: run.progress.discoveredCompetitors + totalDiscovered,
              filteredOutCompetitors: run.progress.filteredOutCompetitors + totalFilteredOut,
              passedCompetitors: run.progress.passedCompetitors + totalPassed,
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
        return true;
      }
      if (error instanceof CollectionProfileBusyError) {
        if (totalDiscovered > 0 || totalFilteredOut > 0 || totalPassed > 0) {
          await updateRunProgress(
            database,
            run.runId,
            {
              ...run.progress,
              discoveredCompetitors: run.progress.discoveredCompetitors + totalDiscovered,
              filteredOutCompetitors: run.progress.filteredOutCompetitors + totalFilteredOut,
              passedCompetitors: run.progress.passedCompetitors + totalPassed,
            },
            now,
          );
        }
        return false;
      }
      // 单个关键词/频道搜图失败不中断整批，记录错误摘要并推进到下一个
      const message = error instanceof Error ? error.message : "SHEIN discovery failed.";
      await database.execute(
        `UPDATE auto_selection_runs SET error_detail = $1, updated_at = $2 WHERE run_id = $3`,
        [message.slice(0, 500), errTs, run.runId],
      );
      const errorWithLog = upsertAutoSelectionSourceLog(
        {
          ...run.progress,
          keywordIndex: run.progress.keywordIndex + 1,
          discoveredCompetitors: run.progress.discoveredCompetitors + totalDiscovered,
          filteredOutCompetitors: run.progress.filteredOutCompetitors + totalFilteredOut,
          passedCompetitors: run.progress.passedCompetitors + totalPassed,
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
          ...(Object.keys(totalFilterBreakdown).length > 0 ? { filterBreakdown: totalFilterBreakdown } : {}),
          status: "error",
          errorMessage: message.slice(0, 300),
          updatedAt: errTs,
        },
      );
      const nextProgress = syncAutoSelectionProgressTelemetry(errorWithLog, "running", errTs);
      await updateRunProgress(database, run.runId, nextProgress, now);
      return true;
    }
  }

  // Phase B: 对通过第一道门控的竞品逐个跑 1688 以图搜款与利润评估
  const pendingCandidateRow = await database.queryOne<AutoSelectionCandidateRow>(
    `
      SELECT ${candidateSelectColumns}
      FROM auto_selection_candidates
      WHERE run_id = $1
        AND filter_status = 'passed'
        AND supplier_matches_json IS NULL
        AND sourcing_error IS NULL
      ORDER BY created_at ASC
      LIMIT 1
    `,
    [run.runId],
  );

  if (pendingCandidateRow) {
    const candidate = mapCandidateRow(pendingCandidateRow);
    if (throttleMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, throttleMs));
    }
    try {
      let competitorPriceUsd = candidate.competitorPriceUsd;
      let competitorReviewCount = candidate.competitorReviewCount;
      let competitorProductUrl = candidate.competitorProductUrl;
      let productRelationId = candidate.productRelationId;
      let priceEstimated = candidate.priceEstimated;

      const needsRealPriceLookup =
        candidate.priceEstimated ||
        (candidate.sourceKeyword === "channel:market_ranking" &&
          candidate.competitorProductUrl.includes("/pdsearch/"));
      if (needsRealPriceLookup && candidate.competitorProductId) {
        const skcCacheKey = `shein:skc:${candidate.competitorProductId.trim().toLowerCase()}`;
        let skcItems = await readValidSearchCache(database, skcCacheKey, now);
        if (!skcItems) {
          try {
            skcItems = await collectionService.searchSheinCompetitors({
              keyword: candidate.competitorProductId,
              sort: "recommend",
              limit: 3,
            });
            if (skcItems.length > 0) {
              await writeSearchCache(database, skcCacheKey, skcItems, now, SEARCH_CACHE_TTL_MS);
            }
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
          skcItems,
        );
        if (matched && matched.priceUsd > 0) {
          competitorPriceUsd = matched.priceUsd;
          competitorReviewCount = matched.reviewCount;
          competitorProductUrl = matched.canonicalUrl || competitorProductUrl;
          productRelationId = matched.productRelationId ?? productRelationId;
          priceEstimated = false;
        }
      }

      const matches = await collectionService.search1688ByImage({
        imageUrl: candidate.competitorImageUrl,
        limit: run.config.imageSearchLimit,
      });

      const blockedSupplierIds = await loadHistoricallyBlockedSupplierIds(database);
      const rankedIndices = rankSupplierMatches(
        matches,
        run.config.maxMoq,
        run.config.minCoreSizesCovered,
        blockedSupplierIds,
      );
      if (rankedIndices.length === 0) {
        await database.execute(
          `
            UPDATE auto_selection_candidates
            SET supplier_matches_json = '[]', sourcing_error = 'no_1688_matches',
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
          ],
        );
        const nextProgress = syncAutoSelectionProgressTelemetry(
          { ...run.progress, failedSourcingCount: run.progress.failedSourcingCount + 1 },
          "running",
          now.toISOString(),
          { currentStage: "source_1688" },
        );
        await updateRunProgress(database, run.runId, nextProgress, now);
        return true;
      }

      const competitorItem = {
        productId: candidate.competitorProductId,
        canonicalUrl: competitorProductUrl,
        title: candidate.competitorTitle,
        priceUsd: competitorPriceUsd,
        reviewCount: competitorReviewCount,
        mainImageUrl: candidate.competitorImageUrl,
        isNewArrival: false,
      };
      const resolvedVlmReviewer = options.vlmReviewer !== undefined
        ? options.vlmReviewer
        : (() => {
            const cfg = readSelectionVlmConfig();
            return cfg ? createSelectionVlmReviewer(cfg) : null;
          })();

      // 最多尝试前 3 个高优 1688 货源：若 VLM 判定首位为非同款 (mismatch)，自动回退至次优货源复核
      const maxSupplierAttempts = Math.min(3, rankedIndices.length);
      let bestIndex = rankedIndices[0]!;
      let best = matches[bestIndex]!;
      let resolved = resolveSupplierEffectiveCostInputs(best, candidate.competitorTitle);
      let forwarder = await requestForwarder(
        database,
        run.config.forwarderId ? { forwarderId: run.config.forwarderId } : {},
      );
      let evaluation = evaluateWithForwarder({
        category: candidate.category,
        productCode: best.productId,
        supplierProductUrl: best.canonicalUrl,
        supplierPriceCny: resolved.supplierPriceCny,
        shippingCostCny: resolved.shippingCostCny,
        weightKg: resolved.weightKg,
        competitorProductUrl: toSupportedSheinDetailUrl(competitorProductUrl),
        competitorPriceUsd,
        ...(forwarder?.forwarderId ? { forwarderId: forwarder.forwarderId } : {}),
      }, forwarder);
      let rankScore = 0;
      let funnel!: Awaited<ReturnType<typeof evaluateCandidateFunnel>>;

      for (let attempt = 0; attempt < maxSupplierAttempts; attempt += 1) {
        const candidateIdx = rankedIndices[attempt]!;
        const supplierMatch = matches[candidateIdx]!;
        const supplierCost = resolveSupplierEffectiveCostInputs(supplierMatch, candidate.competitorTitle);
        const selectedForwarder = await selectBestForwarderForCandidate(database, {
          category: candidate.category,
          competitorPriceUsd,
          supplierPriceCny: supplierCost.supplierPriceCny,
          shippingCostCny: supplierCost.shippingCostCny,
          weightKg: supplierCost.weightKg,
          lockedForwarderId: run.config.forwarderId ?? null,
        });
        const candidateEval = evaluateWithForwarder({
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
          productCode: supplierMatch.productId,
          supplierProductUrl: supplierMatch.canonicalUrl,
          supplierPriceCny: supplierCost.supplierPriceCny,
          shippingCostCny: supplierCost.shippingCostCny,
          weightKg: supplierCost.weightKg,
          shoeType: supplierCost.shoeType,
          forwarder: selectedForwarder,
          evaluation: candidateEval,
          competitor: competitorItem,
          supplier: supplierMatch,
          maxMoq: run.config.maxMoq,
          minCoreSizesCovered: run.config.minCoreSizesCovered,
          keywordRankingType: candidate.keywordRankingType,
          rankSignal: candidate.rankSignal,
          enableVlmReview: run.config.enableVlmReview !== false,
          enableSeasonGate: run.config.enableSeasonGate !== false,
          vlmReviewer: resolvedVlmReviewer,
          now,
        });

        bestIndex = candidateIdx;
        best = supplierMatch;
        resolved = supplierCost;
        forwarder = selectedForwarder;
        evaluation = candidateEval;
        funnel = candidateFunnel;
        rankScore = computeCandidateRankScore({
          evaluation: candidateEval,
          competitor: competitorItem,
          supplier: supplierMatch,
          maxMoq: run.config.maxMoq,
          minCoreSizesCovered: run.config.minCoreSizesCovered,
          keywordRankingType: candidate.keywordRankingType,
        });

        const isVisualMismatch = candidateFunnel.breakdown.vlm.status === "completed" && candidateFunnel.breakdown.vlm.matchLevel === "mismatch";
        if (!isVisualMismatch) {
          break;
        }
      }
      const recommended = funnel.recommended;

      await database.execute(
        `
          UPDATE auto_selection_candidates
          SET supplier_matches_json = $1, selected_supplier_index = $2,
              supplier_product_id = $3, supplier_product_url = $4,
              supplier_price_cny = $5, shipping_cost_cny = $6, shipping_estimated = $7,
              weight_kg = $8, weight_estimated = $9, moq = $10,
              core_size_coverage_json = $11, shoe_type = $12,
              product_code = $13, forwarder_id = $14, evaluation_json = $15,
              recommended = $16, rank_score = $17, ai_score = $18, ai_score_detail_json = $19,
              competitor_price_usd = $20, price_estimated = $21,
              competitor_review_count = $22, competitor_product_url = $23,
              product_relation_id = $24, updated_at = $25
          WHERE candidate_id = $26
        `,
        [
          JSON.stringify(matches),
          bestIndex,
          best.productId,
          best.canonicalUrl,
          resolved.supplierPriceCny,
          resolved.shippingCostCny,
          resolved.shippingEstimated ? 1 : 0,
          resolved.weightKg,
          resolved.weightEstimated ? 1 : 0,
          best.moq,
          JSON.stringify(best.coreSizeCoverage),
          resolved.shoeType,
          best.productId,
          forwarder?.forwarderId ?? null,
          JSON.stringify(evaluation),
          recommended ? 1 : 0,
          rankScore,
          funnel.breakdown.totalScore,
          JSON.stringify(funnel.breakdown),
          competitorPriceUsd,
          priceEstimated ? 1 : 0,
          competitorReviewCount,
          competitorProductUrl,
          productRelationId,
          now.toISOString(),
          candidate.candidateId,
        ],
      );

      const matchedProgress = syncAutoSelectionProgressTelemetry(
        {
          ...run.progress,
          matchedCandidates: run.progress.matchedCandidates + 1,
          recommendedCount: run.progress.recommendedCount + (recommended ? 1 : 0),
        },
        "running",
        now.toISOString(),
        { currentStage: "evaluate" },
      );
      await updateRunProgress(database, run.runId, matchedProgress, now);
      return true;
    } catch (error) {
      if (error instanceof CollectionDiscoveryAuthError) {
        const pausedProgress = syncAutoSelectionProgressTelemetry(
          run.progress,
          "paused_auth",
          now.toISOString(),
          { currentStage: "source_1688", pausePlatform: error.platform },
        );
        await updateRunProgress(database, run.runId, pausedProgress, now);
        await pauseRunForAuth(database, run.runId, error, now);
        return true;
      }
      if (error instanceof CollectionProfileBusyError) {
        return false;
      }
      const message = error instanceof Error ? error.message : "1688 image search failed.";
      await database.execute(
        `UPDATE auto_selection_candidates SET sourcing_error = $1, updated_at = $2 WHERE candidate_id = $3`,
        [message.slice(0, 500), now.toISOString(), candidate.candidateId],
      );
      const failedSourcingProgress = syncAutoSelectionProgressTelemetry(
        { ...run.progress, failedSourcingCount: run.progress.failedSourcingCount + 1 },
        "running",
        now.toISOString(),
        { currentStage: "source_1688" },
      );
      await updateRunProgress(database, run.runId, failedSourcingProgress, now);
      return true;
    }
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

async function updateRunProgress(
  database: AsyncServiceDatabase,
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
  database: AsyncServiceDatabase,
  runId: string,
  error: CollectionDiscoveryAuthError,
  now: Date,
): Promise<void> {
  await database.execute(
    `
      UPDATE auto_selection_runs
      SET status = 'paused_auth', pause_platform = $1, pause_reason = $2,
          pause_recovery_url = $3, updated_at = $4
      WHERE run_id = $5
    `,
    [error.platform, error.message, error.recoveryUrl, now.toISOString(), runId],
  );
}

async function markRunFailed(
  database: AsyncServiceDatabase,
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
): SheinSearchCompetitorItem | null {
  if (items.length === 0) return null;
  const normalizedSkc = skc.trim().toLowerCase();
  const exact = items.find(
    (item) =>
      item.goodsSn?.trim().toLowerCase() === normalizedSkc ||
      item.productId.trim().toLowerCase() === normalizedSkc,
  );
  if (exact) return exact;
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
