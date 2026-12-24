import type { AppDatabase } from "../../db/pool.js";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { enqueueJob } from "../../jobs/queue.js";
import {
  createCollectionBatch,
  getCollectionBatch,
  getCollectionBatches,
} from "../collection/store.js";
import type {
  SelectionPricing,
  SettlementSelectionPricingPort,
} from "../settlement/ports.js";
import { listStores } from "../store/stores.js";
import { SelectionRequestError } from "./errors.js";

export interface CollectionBatch {
  batchId: string;
  status: string;
  items: Array<{
    status?: string;
    sourceProductId?: string | null;
    errorDetail?: string | null;
  }>;
}

export interface SelectionCollectionPort {
  createBatch(
    urls: string[],
    idempotencyKey: string,
    options?: { force?: boolean },
  ): Promise<{ batchId: string }>;
  getBatch(batchId: string): Promise<CollectionBatch | undefined>;
  getBatches?(batchIds: string[]): Promise<CollectionBatch[] | undefined>;
}

export interface PublishingClaimResult {
  items: Array<{
    sourceProductId: string;
    platform: string;
    platformProductId: string;
    draftId: string;
    existing: boolean;
  }>;
}

export interface SelectionPublishingPort {
  claimPublishingDraft(
    sourceProductId: string,
    platform: string,
    idempotencyKey: string,
  ): Promise<PublishingClaimResult>;
}

export interface SelectionStoreSummary {
  storeId: string;
  name: string;
  platform: string;
  platformStoreId: string;
  connectionStatus: string;
}

export interface SelectionStorePort {
  listStores(): Promise<SelectionStoreSummary[]>;
}

function toCollectionBatch(batch: Record<string, unknown>, fallbackBatchId = ""): CollectionBatch {
  const rawItems = Array.isArray(batch.items) ? batch.items : [];
  return {
    batchId: typeof batch.batchId === "string" ? batch.batchId : fallbackBatchId,
    status: typeof batch.status === "string" ? batch.status : "unknown",
    items: rawItems.map((raw) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      return {
        ...(typeof item.status === "string" ? { status: item.status } : {}),
        sourceProductId: typeof item.sourceProductId === "string" ? item.sourceProductId : null,
        errorDetail: typeof item.errorDetail === "string" ? item.errorDetail : null,
      };
    }),
  };
}

export function createInProcessSelectionCollectionPort(deps: {
  collectionDb: SchemaDatabase;
  appDb: AppDatabase;
  now: () => Date;
}): SelectionCollectionPort {
  return {
    async createBatch(urls, idempotencyKey, options) {
      const result = await createCollectionBatch(
        deps.collectionDb,
        options?.force ? { urls, force: true } : { urls },
        idempotencyKey,
        deps.now(),
      );
      await Promise.all(
        result.queuedPlatforms.map((platform) =>
          enqueueJob(deps.appDb, {
            type: "collection.batch.run",
            capability: platform,
            payload: { batchId: result.batchId, platform },
          }),
        ),
      );
      return { batchId: result.batchId };
    },
    async getBatch(batchId) {
      const batch = await getCollectionBatch(deps.collectionDb, batchId);
      if (!batch) return undefined;
      return toCollectionBatch(batch as Record<string, unknown>, batchId);
    },
    async getBatches(batchIds) {
      const batches = await getCollectionBatches(deps.collectionDb, batchIds);
      return batches.map((batch) => toCollectionBatch(batch as Record<string, unknown>));
    },
  };
}

export function createInProcessSelectionStorePort(deps: {
  storeDb: SchemaDatabase;
}): SelectionStorePort {
  return {
    async listStores() {
      const items = await listStores(deps.storeDb);
      return items.map((store) => ({
        storeId: store.storeId,
        name: store.name,
        platform: store.platform,
        platformStoreId: store.platformStoreId,
        connectionStatus: store.connectionStatus,
      }));
    },
  };
}

export function createHttpSelectionPublishingPort(connection: {
  baseUrl: string;
  token: string;
}): SelectionPublishingPort {
  const baseUrl = connection.baseUrl.replace(/\/$/, "");
  return {
    async claimPublishingDraft(sourceProductId, platform, idempotencyKey) {
      let response: Response;
      try {
        response = await fetch(`${baseUrl}/v1/platform-drafts/claims`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${connection.token}`,
            "content-type": "application/json",
            "idempotency-key": idempotencyKey,
          },
          body: JSON.stringify({ sourceProductIds: [sourceProductId], platform }),
          cache: "no-store",
        });
      } catch {
        throw new SelectionRequestError(
          "publishing_service_unavailable",
          "The configured publishing service could not be reached.",
          409,
        );
      }
      if (!response.ok) {
        throw new SelectionRequestError(
          "publishing_service_unavailable",
          "The publishing service could not accept the collected product.",
          409,
        );
      }
      return (await response.json()) as PublishingClaimResult;
    },
  };
}

export function createInProcessSelectionPricingPort(deps: {
  selectionDb: SchemaDatabase;
}): SettlementSelectionPricingPort {
  return {
    async listSelectionPricing(): Promise<SelectionPricing[]> {
      const rows = await deps.selectionDb.query<{
        selectionId: string;
        productCode: string;
        sourceProductId: string | null;
        category: string;
        decision: string;
        supplierPriceCny: number;
        shippingCostCny: number;
        weightKg: number;
      }>(`
        SELECT
          selection_id AS "selectionId",
          product_code AS "productCode",
          source_product_id AS "sourceProductId",
          category,
          decision,
          supplier_price_cny AS "supplierPriceCny",
          shipping_cost_cny AS "shippingCostCny",
          weight_kg AS "weightKg"
        FROM product_selections
        WHERE product_code <> ''
        ORDER BY created_at DESC, selection_id DESC
      `);
      return rows.map((row) => ({
        selectionId: row.selectionId,
        productCode: row.productCode,
        sourceProductId: row.sourceProductId ?? "",
        category: row.category,
        decision: row.decision,
        supplierPriceCny: finite(row.supplierPriceCny),
        shippingCostCny: finite(row.shippingCostCny),
        weightKg: finite(row.weightKg),
      }));
    },
  };
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
