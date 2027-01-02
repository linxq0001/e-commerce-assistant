import { performanceReport,savePerformance } from "../shoe-performance.js";
import { runShoePublishing } from "../shoe-publishing.js";
import { Hono, type Context } from "hono";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import { SelectionRequestError } from "../errors.js";
import type { SelectionCollectionPort, SelectionPublishingPort } from "../ports.js";
import {
  changeProductSelectionPricingPlans,
  deleteProductSelections,
  evaluateWithForwarder,
  getProductSelection,
  listProductSelections,
  listSelectedSupplierProductIds,
  requestForwarder,
  saveSelectedProduct,
  startProductSelectionCollection,
  startProductSelectionPublishing,
  updateProductSelectionBackupLinks,
  updateSelectedProduct,
  withForwarderComparison,
  type ProductSelectionListFilters,
} from "../product-selection.js";

export interface SelectionProductRouteDeps {
  database: SchemaDatabase;
  collectionPort: SelectionCollectionPort;
  publishingPort?: SelectionPublishingPort;
  now: () => Date;
}

async function readJsonBody(c: Context): Promise<unknown> {
  const rawText = (await c.req.text()).trim();
  if (!rawText) return {};
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new SelectionRequestError("invalid_request", "Provide valid JSON.", 400);
  }
}

function parseBoundedInteger(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > max) return fallback;
  return parsed;
}

export function createSelectionProductRoutes(deps: SelectionProductRouteDeps) {
  return new Hono()
    .get("/shoe-performance",async c=>c.json(await performanceReport(deps.database,Number(c.req.query("days")??30),c.req.query("simulated")==="true",deps.now())))
    .post("/shoe-performance",async c=>c.json(await savePerformance(deps.database,await readJsonBody(c),deps.now())))
    .post("/product-selection-previews", async (c) => {
      const body = await readJsonBody(c);
      const evaluation = evaluateWithForwarder(body, await requestForwarder(deps.database, body));
      return c.json(await withForwarderComparison(deps.database, evaluation), 200);
    })
    .get("/selected-supplier-product-ids", async (c) => {
      return c.json({ productIds: await listSelectedSupplierProductIds(deps.database) }, 200);
    })
    .get("/product-selections", async (c) => {
      const filters: ProductSelectionListFilters = {
        limit: parseBoundedInteger(c.req.query("limit"), 20, 200),
        offset: parseBoundedInteger(c.req.query("offset"), 0, 1_000_000),
        productCode: c.req.query("productCode") ?? "",
        exactProductCode: c.req.query("exactProductCode") ?? "",
        decision: c.req.query("decision") ?? "",
        publishingDraftId: c.req.query("publishingDraftId") ?? "",
      };
      const category = c.req.query("category")?.trim();
      if (category) filters.category = category;
      const recommended = c.req.query("recommended");
      if (recommended === "true" || recommended === "false") {
        filters.recommended = recommended === "true";
      }
      const createdDate = c.req.query("createdDate");
      if (createdDate && /^\d{4}-\d{2}-\d{2}$/.test(createdDate)) {
        filters.createdDate = createdDate;
      }
      return c.json(await listProductSelections(deps.database, filters, deps.collectionPort), 200);
    })
    .post("/product-selections", async (c) => {
      const idempotencyKey = c.req.header("idempotency-key")?.trim();
      if (!idempotencyKey) {
        throw new SelectionRequestError(
          "idempotency_key_required",
          "Provide Idempotency-Key when saving a product selection.",
          400,
        );
      }
      const saved = await saveSelectedProduct(
        deps.database,
        await readJsonBody(c),
        idempotencyKey,
        deps.now(),
      );
      const item = await startProductSelectionCollection(
        deps.database,
        saved.item.selectionId,
        deps.now(),
        deps.collectionPort,
      );
      return c.json({ ...saved, item }, saved.idempotent ? 200 : 201);
    })
    .post("/product-selections/bulk-delete", async (c) => {
      const body = await readJsonBody(c);
      const ids =
        body && typeof body === "object" && !Array.isArray(body)
          ? (body as { selectionIds?: unknown }).selectionIds
          : undefined;
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
        throw new SelectionRequestError("invalid_request", "Provide selection IDs to delete.", 400);
      }
      return c.json(await deleteProductSelections(deps.database, ids), 200);
    })
    .get("/product-selections/:selectionId", async (c) => {
      const result = await getProductSelection(
        deps.database,
        c.req.param("selectionId"),
        deps.collectionPort,
      );
      if (!result) {
        throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
      }
      return c.json(result, 200);
    })
    .patch("/product-selections/:selectionId", async (c) => {
      const result = await updateSelectedProduct(
        deps.database,
        c.req.param("selectionId"),
        await readJsonBody(c),
        deps.now(),
      );
      return c.json(result, 200);
    })
    .delete("/product-selections/:selectionId", async (c) => {
      const result = await deleteProductSelections(deps.database, [c.req.param("selectionId")]);
      if (result.deleted === 0) {
        throw new SelectionRequestError("not_found", "The product selection does not exist.", 404);
      }
      return c.json(result, 200);
    })
    .get("/product-selections/:selectionId/pricing-plans/:forwarderId", async (c) => {
      const selectionId = c.req.param("selectionId");
      const forwarderId = c.req.param("forwarderId");
      const { listProductSelectionPricingPlans } = await import("../product-selection.js");
      return c.json(
        await listProductSelectionPricingPlans(deps.database, selectionId, forwarderId),
        200,
      );
    })
    .post("/product-selections/:selectionId/pricing-plans/:forwarderId", async (c) => {
      const selectionId = c.req.param("selectionId");
      const forwarderId = c.req.param("forwarderId");
      return c.json(
        await changeProductSelectionPricingPlans(
          deps.database,
          selectionId,
          forwarderId,
          await readJsonBody(c),
          deps.now(),
        ),
        200,
      );
    })
    .put("/product-selections/:selectionId/backup-links", async (c) => {
      const result = await updateProductSelectionBackupLinks(
        deps.database,
        c.req.param("selectionId"),
        await readJsonBody(c),
        deps.now(),
      );
      return c.json(result, 200);
    })
    .post("/product-selections/:selectionId/collection", async (c) => {
      const body = (await readJsonBody(c).catch(() => ({}))) as { force?: unknown };
      const result = await startProductSelectionCollection(
        deps.database,
        c.req.param("selectionId"),
        deps.now(),
        deps.collectionPort,
        { force: body?.force === true },
      );
      return c.json(result, 202);
    })
    .post("/product-selections/:selectionId/shoe-publishing", async (c) => {
      const id = c.req.param("selectionId");
      const body = await readJsonBody(c) as Record<string,unknown>;
      if (!deps.publishingPort || !["preflight","publish","retry","refresh","retry-upload"].includes(String(body?.action)))
        throw new SelectionRequestError("invalid_request","请指定七店任务操作",400);
      await runShoePublishing(deps.database,deps.now(),deps.collectionPort,deps.publishingPort,{...body,id});
      return c.json(await getProductSelection(deps.database,id,deps.collectionPort));
    })
    .post("/product-selections/:selectionId/publish", async (c) => {
      if (!deps.publishingPort) {
        throw new SelectionRequestError(
          "publishing_service_unavailable",
          "The publishing service connection is not configured.",
          409,
        );
      }
      const body = (await readJsonBody(c)) as { platform?: unknown };
      const platform = typeof body?.platform === "string" ? body.platform : undefined;
      const result = await startProductSelectionPublishing(
        deps.database,
        c.req.param("selectionId"),
        platform,
        deps.now(),
        deps.collectionPort,
      );
      return c.json(result, 202);
    });
}
