import type { SchemaDatabase } from "../../db/schema-db.js";
import { SelectionRequestError } from "./errors.js";
import type { SelectionCollectionPort, SelectionPublishingPort } from "./ports.js";

export type ShoeTarget = {
  storeId: string;
  status:
    | "waiting"
    | "failed"
    | "draft"
    | "ready"
    | "submitted"
    | "unknown"
    | "upload_failed"
    | "published"
    | "rejected";
  detail: string;
  draftId?: string;
  revisionId?: string;
  attemptId?: string;
};
export type ShoeScope = {
  selectionId: string;
  storeId: string;
  offerId: string;
  quoteUsd: number;
  weightGrams: number;
};
type Flow = {
  kind: "shoe-us-v1";
  templateId?:string;
  stores: ShoeTarget[];
  quoteUsd: number;
  unitRevenue: number;
  unitCost: number;
  forwarderId: string | null;
  weightKg: number;
  url: string;
  target: string;
  cost: number;
  freight: number;
};
function targets(): ShoeTarget[] {
  const ids = (process.env.SHEIN_US_SHOE_STORE_IDS ?? "").split(",").map((s) => s.trim());
  return ids.length === 7 && ids.every(Boolean) && new Set(ids).size === 7
    ? ids.map((storeId) => ({ storeId, status: "waiting", detail: "等待采集" }))
    : [];
}

export function shoeFlow(
  item: {
    input: { supplierProductUrl: string; weightKg: number; supplierPriceCny: number; shippingCostCny: number };
    calculations: { suggestedSalePriceUsd: number; targetRevenueCny:number; totalCostCny:number };
    forwarderId: string | null;
  },
  target: string,
): Flow {
  return {
    kind: "shoe-us-v1",
    target,
    stores: targets(),
    url: item.input.supplierProductUrl,
    weightKg: item.input.weightKg,
    cost: item.input.supplierPriceCny,
    freight: item.input.shippingCostCny,
    forwarderId: item.forwarderId,
    quoteUsd: item.calculations.suggestedSalePriceUsd,
    unitRevenue:item.calculations.targetRevenueCny,unitCost:item.calculations.totalCostCny,
  };
}

const conflict = (detail: string) => new SelectionRequestError("shoe_publishing", detail, 409);
const message = (e: unknown) => (e instanceof Error ? e.message : "服务不可用");
const platform = "shein-us-marketplace";

export const verifiedShoePricing = `(forwarder_id = publishing_result_json::jsonb->>'forwarderId'
       AND supplier_product_url = publishing_result_json::jsonb->>'url'
       AND weight_kg = (publishing_result_json::jsonb->>'weightKg')::real
       AND supplier_price_cny = (publishing_result_json::jsonb->>'cost')::real
       AND shipping_cost_cny = (publishing_result_json::jsonb->>'freight')::real
       AND pricing_quote_usd = (publishing_result_json::jsonb->>'quoteUsd')::real
       AND pricing_discount_rate = 0.65::real
       AND EXISTS (SELECT 1 FROM product_selection_pricing_plans plan
        WHERE plan.selection_id=product_selections.selection_id AND plan.forwarder_id=product_selections.forwarder_id
        AND plan.is_current=1 AND plan.discount_rate=0.65 AND plan.quote_usd::real=product_selections.pricing_quote_usd))`;

// 入选与排队之间即使重启，仍沿用同一采集键。与后台巡检共用选品行锁。
export async function collectVerifiedShoe(db: SchemaDatabase, id: string, collection: SelectionCollectionPort) {
  await db.transaction(async (tx) => {
    const row = await tx.queryOne<{ url: string }>(
      `SELECT supplier_product_url AS url FROM product_selections
      WHERE selection_id=$1 AND collection_batch_id IS NULL AND publishing_result_json::jsonb->>'kind'='shoe-us-v1'
      AND ${verifiedShoePricing} FOR UPDATE`,
      [id],
    );
    if (!row) return;
    try {
      const { batchId } = await collection.createBatch([row.url], `product-selection:${id}`);
      await tx.execute("UPDATE product_selections SET collection_batch_id=$1 WHERE selection_id=$2", [
        batchId,
        id,
      ]);
    } catch (e) {
      await tx.execute(
        "UPDATE product_selections SET publish_status='failed',publish_error_detail=$1 WHERE selection_id=$2",
        ["采集待处理：" + message(e), id],
      );
    }
  });
}

export async function runShoePublishing(
  db: SchemaDatabase,
  now: Date,
  collection: SelectionCollectionPort,
  port: SelectionPublishingPort,
  command?: { id: string; action?: unknown; storeId?: unknown; confirmed?: unknown; revisionId?: unknown },
) {
  return db.transaction(async (tx) => {
    const row = await tx.queryOne<{
      id: string;
      batch: string;
      source: string | null;
      flow: Flow;
      valid: boolean;
    }>(
      `
      SELECT selection_id AS id, collection_batch_id AS batch, source_product_id AS source,
      publishing_result_json::jsonb AS flow,
      ${verifiedShoePricing} AS valid
      FROM product_selections
      WHERE category='women_shoes' AND decision='selected' AND publishing_result_json::jsonb->>'kind'='shoe-us-v1'
      AND ${command ? "selection_id=$1" : "publish_status IN ('collecting','publishing')"}
      ORDER BY updated_at,selection_id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      command ? [command.id] : [],
    );
    if (!row) {
      if (command) throw conflict("任务不存在或处理中，请刷新");
      return false;
    }
    const { flow, id } = row;
    if (command?.action === "retry" && !flow.stores.length) flow.stores = targets();
    const selected = flow.stores.find((s) => s.storeId === command?.storeId);
    let error: string | null = null;
    if (row.valid && !row.batch && !row.source) {
      try {
        row.batch = (await collection.createBatch([flow.url], `product-selection:${id}`)).batchId;
      } catch (e) {
        error = "采集待处理：" + message(e);
      }
    }
    if (!flow.stores.length) error = "请配置 SHEIN_US_SHOE_STORE_IDS 七个不同的美国站店铺 ID 后重试";
    else if (!row.valid) error = "货源、成本、货代或65折报价已变更，请核对入选时的核验数据";
    else if (!row.source && !error) {
      const batch = await collection.getBatch(row.batch);
      const item = batch?.items[0];
      if (
        batch &&
        batch.items.length === 1 &&
        ["succeeded", "completed_with_errors"].includes(batch.status) &&
        item?.sourceProductId &&
        ["succeeded", "duplicate"].includes(item.status ?? "")
      )
        row.source = item.sourceProductId;
      else if (!batch || !["queued", "collecting"].includes(batch.status))
        error = item?.errorDetail || "采集待处理，请核对登录及批次状态：" + (batch?.status ?? "批次不存在");
    }
    if (!error && row.source && port.prepareShoeTemplate && !flow.templateId) {
      try {
        flow.templateId=await port.prepareShoeTemplate(row.source,{selectionId:id,storeId:"",
          offerId:/\/offer\/(\d+)/.exec(flow.url)?.[1]??"",quoteUsd:flow.quoteUsd,weightGrams:Math.round(flow.weightKg*1000)});
      }catch(e){error=message(e)}
    }
    if (command?.action === "retry-upload") {
      if (
        error ||
        !selected?.attemptId ||
        !port.retryShoeUpload ||
        selected.status !== "upload_failed" ||
        command.confirmed !== true
      )
        throw conflict(error || "仅允许确认后重试未提交的失败上传");
      await port.retryShoeUpload(selected.attemptId);
      selected.status = "submitted";
      selected.detail = "已重试原上传任务";
    } else if (command?.action === "publish" || command?.action === "preflight") {
      if (
        error ||
        !row.source ||
        !selected?.draftId ||
        !port.reviewShoeDraft ||
        !["draft", "ready"].includes(selected.status)
      )
        throw conflict(error || "该店没有可操作草稿");
      const publish = command.action === "publish";
      if (
        publish &&
        (command.confirmed !== true ||
          selected.status !== "ready" ||
          !selected.revisionId ||
          selected.revisionId !== command.revisionId)
      )
        throw conflict("须先预检并确认当前店铺与草稿版本");
      try {
        const result = await port.reviewShoeDraft(
          selected.draftId,
          selected.storeId,
          publish ? selected.revisionId : undefined,
        );
        selected.detail = result.detail;
        if (result.ok && publish && result.attemptId) {
          selected.status = "submitted";
          selected.attemptId = result.attemptId;
        } else if (result.ok && !publish && result.revisionId) {
          selected.status = "ready";
          selected.revisionId = result.revisionId;
        } else selected.status = publish && result.ok ? "unknown" : "draft";
      } catch (e) {
        selected.status = publish ? "unknown" : "draft";
        selected.detail = message(e);
      }
    } else if (!error && row.source) {
      for (const s of flow.stores) {
        if ((s.status === "unknown" || s.status === "ready") && !s.attemptId && s.draftId && s.revisionId) {
          const recovered = await port.findShoeAttempt?.(s.draftId, s.storeId, s.revisionId);
          if (recovered) {
            s.attemptId = recovered;
            s.status = "submitted";
          }
        }
        if ((s.status === "submitted" || s.status === "unknown") && s.attemptId && port.shoeAttempt) {
          const attempt = await port.shoeAttempt(s.attemptId, s.storeId);
          s.detail =
            attempt?.status === "awaiting_connection"
              ? "等待店铺登录"
              : attempt?.detail || "未找到发布结果，请核对";
          if (
            attempt?.status === "published" ||
            attempt?.status === "rejected" ||
            attempt?.status === "upload_failed"
          )
            s.status = attempt.status;
          else if (!attempt || ["failed", "result_unknown", "cancelled"].includes(attempt.status))
            s.status = "unknown";
          else s.status = "submitted";
          continue;
        }
        if (s.status !== "waiting" && !(command?.action === "retry" && s === selected && s.status === "failed"))
          continue;
        try {
          const offerId = /\/offer\/(\d+)/.exec(flow.url)?.[1];
          if (!offerId) throw conflict("无法核对1688货源编号");
          const result = await port.claimPublishingDraft(row.source, platform, `shoe:${id}:${s.storeId}`, {
            selectionId: id,
            storeId: s.storeId,
            offerId,
            quoteUsd: flow.quoteUsd,
            weightGrams: Math.round(flow.weightKg * 1000),
          });
          const draft = result.items[0];
          if (!draft?.draftId || draft.sourceProductId !== row.source || draft.platform !== platform)
            throw conflict("草稿与采集货源不符");
          s.draftId = draft.draftId;
          s.status = "draft";
          s.detail = "待审核图片、英文标题与规格";
        } catch (e) {
          s.status = "failed";
          s.detail = message(e);
        }
      }
    }
    const status = error
      ? "failed"
      : !row.source
        ? "collecting"
        : flow.stores.some((s) => s.status === "submitted")
          ? "publishing"
          : flow.stores.some((s) => s.draftId)
            ? "draft_created"
            : "failed";
    await tx.execute(
      `UPDATE product_selections SET publishing_result_json=$1, publish_status=$2,
      source_product_id=$3, publish_error_detail=$4, updated_at=$5,publishing_store_ids_json=$6,collection_batch_id=$8 WHERE selection_id=$7`,
      [
        JSON.stringify(flow),
        status,
        row.source,
        error,
        now.toISOString(),
        JSON.stringify(flow.stores.map((s) => s.storeId)),
        id,
        row.batch,
      ],
    );
    return true;
  });
}
