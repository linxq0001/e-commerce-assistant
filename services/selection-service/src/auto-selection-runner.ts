import type { AsyncServiceDatabase } from "@commerce/service-runtime";
import {
  computeCandidateRankScore,
  resolveSupplierEffectiveCostInputs,
  selectBestSupplierIndex,
} from "./auto-selection-rules.js";
import {
  buildSearchCacheKey,
  CHANNEL_SEARCH_CACHE_TTL_MS,
  candidateSelectColumns,
  evaluateCandidateFunnel,
  getAutoSelectionRun,
  ingestCompetitorSeeds,
  mapCandidateRow,
  readValidSearchCache,
  SEARCH_CACHE_TTL_MS,
  toSupportedSheinDetailUrl,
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
    await database.execute(
      `
        UPDATE auto_selection_runs
        SET status = 'running', started_at = COALESCE(started_at, $1), updated_at = $2
        WHERE run_id = $3
      `,
      [timestamp, timestamp, run.runId],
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
    const startPage = keywordEntry.page ?? 1;
    const remainingRunQuota = Math.max(0, run.config.maxCompetitors - run.progress.passedCompetitors);
    const channelTarget = Math.min(
      remainingRunQuota,
      Math.max(1, Math.ceil(run.config.maxCompetitors / Math.max(1, run.config.keywords.length))),
    );
    const maxExtraPages = channel === "new_arrivals" ? 4 : channel !== "keyword" ? 3 : 0;

    let totalDiscovered = 0;
    let totalFilteredOut = 0;
    let totalPassed = 0;
    let currentPage = startPage;

    try {
      for (let pageAttempt = 0; pageAttempt <= maxExtraPages; pageAttempt += 1) {
        const cacheKey = buildSearchCacheKey(
          keywordEntry.keyword,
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
          if (keywordThrottleMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, keywordThrottleMs));
          }
          items = channel !== "keyword"
            ? await collectionService.searchSheinCompetitors({
                channel,
                category: run.config.category,
                page: currentPage,
                limit: run.config.perKeywordLimit,
              })
            : await collectionService.searchSheinCompetitors({
                keyword: keywordEntry.keyword,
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
        } = await ingestCompetitorSeeds(
          database,
          snapshotRun,
          items,
          keywordEntry.keyword,
          keywordEntry.rankingType ?? "manual",
          now,
          { channel },
        );

        totalDiscovered += discoveredCount;
        totalFilteredOut += filteredOutCount;
        totalPassed += passedCount;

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

      const nextProgress: AutoSelectionRunProgress = {
        ...run.progress,
        keywordIndex: run.progress.keywordIndex + 1,
        discoveredCompetitors: run.progress.discoveredCompetitors + totalDiscovered,
        filteredOutCompetitors: run.progress.filteredOutCompetitors + totalFilteredOut,
        passedCompetitors: run.progress.passedCompetitors + totalPassed,
      };
      await updateRunProgress(database, run.runId, nextProgress, now);
      return true;
    } catch (error) {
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
      if (error instanceof CollectionDiscoveryAuthError) {
        await pauseRunForAuth(database, run.runId, error, now);
        return true;
      }
      if (error instanceof CollectionProfileBusyError) {
        return false;
      }
      // 单个关键词/频道搜图失败不中断整批，记录错误摘要并推进到下一个
      const message = error instanceof Error ? error.message : "SHEIN discovery failed.";
      await database.execute(
        `UPDATE auto_selection_runs SET error_detail = $1, updated_at = $2 WHERE run_id = $3`,
        [message.slice(0, 500), now.toISOString(), run.runId],
      );
      const nextProgress: AutoSelectionRunProgress = {
        ...run.progress,
        keywordIndex: run.progress.keywordIndex + 1,
        discoveredCompetitors: run.progress.discoveredCompetitors + totalDiscovered,
        filteredOutCompetitors: run.progress.filteredOutCompetitors + totalFilteredOut,
        passedCompetitors: run.progress.passedCompetitors + totalPassed,
      };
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

      const bestIndex = selectBestSupplierIndex(
        matches,
        run.config.maxMoq,
        run.config.minCoreSizesCovered,
      );
      if (bestIndex < 0) {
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
        await updateRunProgress(
          database,
          run.runId,
          { ...run.progress, failedSourcingCount: run.progress.failedSourcingCount + 1 },
          now,
        );
        return true;
      }

      const best = matches[bestIndex]!;
      const resolved = resolveSupplierEffectiveCostInputs(best, candidate.competitorTitle);
      const forwarder = await requestForwarder(
        database,
        run.config.forwarderId ? { forwarderId: run.config.forwarderId } : {},
      );
      const evaluation = evaluateWithForwarder({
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
      const competitorItem = {
        productId: candidate.competitorProductId,
        canonicalUrl: competitorProductUrl,
        title: candidate.competitorTitle,
        priceUsd: competitorPriceUsd,
        reviewCount: competitorReviewCount,
        mainImageUrl: candidate.competitorImageUrl,
        isNewArrival: false,
      };
      const rankScore = computeCandidateRankScore({
        evaluation,
        competitor: competitorItem,
        supplier: best,
        maxMoq: run.config.maxMoq,
        minCoreSizesCovered: run.config.minCoreSizesCovered,
        keywordRankingType: candidate.keywordRankingType,
      });

      const resolvedVlmReviewer = options.vlmReviewer !== undefined
        ? options.vlmReviewer
        : (() => {
            const cfg = readSelectionVlmConfig();
            return cfg ? createSelectionVlmReviewer(cfg) : null;
          })();
      const funnel = await evaluateCandidateFunnel(database, {
        category: candidate.category,
        productCode: best.productId,
        supplierProductUrl: best.canonicalUrl,
        supplierPriceCny: resolved.supplierPriceCny,
        shippingCostCny: resolved.shippingCostCny,
        weightKg: resolved.weightKg,
        shoeType: resolved.shoeType,
        forwarder,
        evaluation,
        competitor: competitorItem,
        supplier: best,
        maxMoq: run.config.maxMoq,
        minCoreSizesCovered: run.config.minCoreSizesCovered,
        keywordRankingType: candidate.keywordRankingType,
        rankSignal: candidate.rankSignal,
        enableVlmReview: run.config.enableVlmReview !== false,
        enableSeasonGate: run.config.enableSeasonGate !== false,
        vlmReviewer: resolvedVlmReviewer,
        now,
      });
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

      await updateRunProgress(
        database,
        run.runId,
        {
          ...run.progress,
          matchedCandidates: run.progress.matchedCandidates + 1,
          recommendedCount: run.progress.recommendedCount + (recommended ? 1 : 0),
        },
        now,
      );
      return true;
    } catch (error) {
      if (error instanceof CollectionDiscoveryAuthError) {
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
      await updateRunProgress(
        database,
        run.runId,
        { ...run.progress, failedSourcingCount: run.progress.failedSourcingCount + 1 },
        now,
      );
      return true;
    }
  }

  // 所有关键词与合格竞品都处理完成
  if (run.progress.discoveredCompetitors === 0 && run.errorDetail) {
    await markRunFailed(database, run, now, run.errorDetail);
    return true;
  }
  const finishedAt = now.toISOString();
  await database.execute(
    `UPDATE auto_selection_runs SET status = 'completed', finished_at = $1, updated_at = $2 WHERE run_id = $3`,
    [finishedAt, finishedAt, run.runId],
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
  await database.execute(
    `
      UPDATE auto_selection_runs
      SET status = 'failed', error_detail = $1, finished_at = $2, updated_at = $3
      WHERE run_id = $4
    `,
    [detail, ts, ts, run.runId],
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
