import type { AsyncDatabaseQueryable } from "@commerce/service-runtime";
import { normalizeSourceUrl } from "../../collection-url.js";

export interface StoreDedupeResult {
  status: "none" | "similar_warning" | "exact_duplicate";
  matchedSelectionId: string | null;
  reason: string | null;
}

export function hammingDistanceHex(hashA: string, hashB: string): number | null {
  if (!hashA || !hashB || hashA.length !== hashB.length) return null;
  let dist = 0;
  for (let i = 0; i < hashA.length; i += 1) {
    const a = Number.parseInt(hashA[i]!, 16);
    const b = Number.parseInt(hashB[i]!, 16);
    if (Number.isNaN(a) || Number.isNaN(b)) return null;
    let xor = a ^ b;
    while (xor > 0) {
      dist += xor & 1;
      xor >>= 1;
    }
  }
  return dist;
}

/**
 * Checks whether a candidate collides with an already-selected product in `product_selections`
 * or an already-promoted radar candidate (by canonical URL or perceptual image hash).
 */
export async function checkInStoreDuplicate(
  database: AsyncDatabaseQueryable,
  input: {
    supplierUrls: readonly string[];
    competitorUrl?: string | null;
    primaryImageHash?: string | null;
  },
): Promise<StoreDedupeResult> {
  const normalizedSuppliers = input.supplierUrls
    .map((u) => {
      try { return normalizeSourceUrl(u); } catch { return u.trim(); }
    })
    .filter(Boolean);
  const normalizedCompetitor = input.competitorUrl
    ? (() => { try { return normalizeSourceUrl(input.competitorUrl!); } catch { return input.competitorUrl!.trim(); } })()
    : null;

  const existingSelections = await database.query<{
    selectionId: string;
    supplierProductUrl: string;
    competitorProductUrl: string;
  }>(
    `
      SELECT selection_id AS "selectionId",
        supplier_product_url AS "supplierProductUrl",
        competitor_product_url AS "competitorProductUrl"
      FROM product_selections
    `,
  );

  for (const row of existingSelections) {
    if (normalizedSuppliers.includes(row.supplierProductUrl)) {
      return {
        status: "exact_duplicate",
        matchedSelectionId: row.selectionId,
        reason: `与已入选商品 (${row.selectionId}) 的 1688 货源链接完全一致`,
      };
    }
    if (normalizedCompetitor && row.competitorProductUrl === normalizedCompetitor) {
      return {
        status: "exact_duplicate",
        matchedSelectionId: row.selectionId,
        reason: `与已入选商品 (${row.selectionId}) 的对标竞品链接完全一致`,
      };
    }
  }

  if (input.primaryImageHash) {
    const existingPromoted = await database.query<{
      id: string;
      promotedSelectionId: string | null;
      primaryImageHash: string | null;
    }>(
      `
        SELECT id, promoted_selection_id AS "promotedSelectionId", primary_image_hash AS "primaryImageHash"
        FROM radar_candidates
        WHERE review_status = 'promoted' AND primary_image_hash IS NOT NULL
      `,
    );
    for (const row of existingPromoted) {
      if (!row.primaryImageHash) continue;
      const dist = hammingDistanceHex(input.primaryImageHash, row.primaryImageHash);
      if (dist !== null && dist <= 4) {
        return {
          status: "exact_duplicate",
          matchedSelectionId: row.promotedSelectionId ?? row.id,
          reason: `主图与已入选款高度撞图 (汉明距离 ${dist})`,
        };
      }
      if (dist !== null && dist <= 9) {
        return {
          status: "similar_warning",
          matchedSelectionId: row.promotedSelectionId ?? row.id,
          reason: `主图与已入选款较为相似 (汉明距离 ${dist})，请注意差异化`,
        };
      }
    }
  }

  return { status: "none", matchedSelectionId: null, reason: null };
}
