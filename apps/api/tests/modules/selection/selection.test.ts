import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { platformJobs } from "../../../src/db/schema/platform.js";
import {
  importForwarderReceipts,
  importOfficialOrderLines,
} from "../../../src/modules/settlement/store.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

describe("selection core Hono module & in-process ports", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-sel-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_selection_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) await rm(mediaDir, { recursive: true, force: true });
  });

  test("manages forwarders, selections, pricing plans, backup links, in-process collection & settlement pricing", async () => {
    const now = new Date("2026-10-12T08:00:00.000Z");
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      now: () => now,
    });

    // 1. Forwarders CRUD + primary switch
    const fwdListRes = await app.request("/api/selection/forwarders");
    expect(fwdListRes.status).toBe(200);
    const fwdListBody = (await fwdListRes.json()) as {
      primaryForwarderId: string;
      items: Array<{ forwarderId: string; name: string }>;
    };
    expect(fwdListBody.items).toHaveLength(1);
    expect(fwdListBody.primaryForwarderId).toBe("forwarder-default");

    const createFwdRes = await app.request("/api/selection/forwarders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "极速货代",
        internationalFreightCnyPerKg: 90,
        packingFeeCny: 4,
        operationFeeCny: 1,
        lastMileFeeCny: 38,
      }),
    });
    expect(createFwdRes.status).toBe(201);
    const createdFwd = (await createFwdRes.json()) as { forwarderId: string; name: string };
    expect(createdFwd.name).toBe("极速货代");

    // 2. Preview evaluation
    const previewRes = await app.request("/api/selection/product-selection-previews", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        category: "women_shoes",
        productCode: "SHOE-1001",
        supplierProductUrl: "https://detail.1688.com/offer/778899001122.html?spm=a261y",
        supplierPriceCny: 38,
        shippingCostCny: 2,
        weightKg: 0.45,
        competitorProductUrl: "https://us.shein.com/Women-Sandals-p-12345678.html?src=home",
        competitorPriceUsd: 24.5,
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      forwarder: { forwarderId: string };
      forwarderComparison: Array<{ forwarderId: string }>;
      recommendation: { recommended: boolean };
    };
    expect(previewBody.forwarderComparison).toHaveLength(2);
    expect(previewBody.recommendation.recommended).toBe(true);

    // 3. Create selection with idempotency -> triggers in-process collection batch + platform.jobs
    const createSelPayload = {
      category: "women_shoes",
      productCode: "SHOE-1001",
      supplierProductUrl: "https://detail.1688.com/offer/778899001122.html",
      supplierPriceCny: 38,
      shippingCostCny: 2,
      weightKg: 0.45,
      competitorProductUrl: "https://us.shein.com/Women-Sandals-p-12345678.html",
      competitorPriceUsd: 24.5,
    };
    const createSelRes = await app.request("/api/selection/product-selections", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "sel-idem-1",
      },
      body: JSON.stringify(createSelPayload),
    });
    expect(createSelRes.status).toBe(201);
    const createdSel = (await createSelRes.json()) as {
      idempotent: boolean;
      item: {
        selectionId: string;
        collection: { batchId: string; batchStatus: string };
        pricingPlans: Array<{ planId: string; name: string; isCurrent: boolean }>;
      };
    };
    expect(createdSel.idempotent).toBe(false);
    expect(createdSel.item.collection.batchId).toBeTruthy();
    expect(createdSel.item.collection.batchStatus).toBe("queued");
    expect(createdSel.item.pricingPlans.length).toBeGreaterThanOrEqual(2);
    const selectionId = createdSel.item.selectionId;

    // Idempotent replay -> 200
    const replaySelRes = await app.request("/api/selection/product-selections", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "sel-idem-1",
      },
      body: JSON.stringify(createSelPayload),
    });
    expect(replaySelRes.status).toBe(200);
    expect((await replaySelRes.json()) as { idempotent: boolean }).toMatchObject({ idempotent: true });

    // Check collection batch exists in collection schema and job queued in platform.jobs
    const batchRes = await app.request(`/api/collection/batches/${createdSel.item.collection.batchId}`);
    expect(batchRes.status).toBe(200);
    const jobs = await dbHandle.ctx.db.select().from(platformJobs);
    expect(jobs.some((job) => job.type === "collection.batch.run" && job.capability === "1688")).toBe(true);

    // 4. List & supplier product IDs
    const listSelRes = await app.request("/api/selection/product-selections?productCode=SHOE-1001");
    expect(listSelRes.status).toBe(200);
    expect(await listSelRes.json()).toMatchObject({
      page: { total: 1 },
    });

    const idsRes = await app.request("/api/selection/selected-supplier-product-ids");
    expect(idsRes.status).toBe(200);
    expect(await idsRes.json()).toEqual({ productIds: ["778899001122"] });

    // 5. Update forwarder on selection + pricing plans + backup links
    const patchSelRes = await app.request(`/api/selection/product-selections/${selectionId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        supplierPriceCny: 40,
        shippingCostCny: 3,
        weightKg: 0.5,
        forwarderId: createdFwd.forwarderId,
      }),
    });
    expect(patchSelRes.status).toBe(200);
    expect(await patchSelRes.json()).toMatchObject({
      forwarder: { forwarderId: createdFwd.forwarderId, name: "极速货代" },
    });

    const plansRes = await app.request(
      `/api/selection/product-selections/${selectionId}/pricing-plans/${createdFwd.forwarderId}`,
    );
    expect(plansRes.status).toBe(200);

    const addPlanRes = await app.request(
      `/api/selection/product-selections/${selectionId}/pricing-plans/${createdFwd.forwarderId}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          name: "测试活动价",
          quoteUsd: 28,
          discountRate: 0.7,
        }),
      },
    );
    expect(addPlanRes.status).toBe(200);
    const addedPlanBody = (await addPlanRes.json()) as {
      planId: string;
      plans: Array<{ name: string }>;
    };
    expect(addedPlanBody.plans.some((plan) => plan.name === "测试活动价")).toBe(true);

    const backupRes = await app.request(
      `/api/selection/product-selections/${selectionId}/backup-links`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          backupSupplierProductUrls: ["https://detail.1688.com/offer/999000111222.html"],
        }),
      },
    );
    expect(backupRes.status).toBe(200);
    expect(await backupRes.json()).toMatchObject({
      backupSupplierProductUrls: ["https://detail.1688.com/offer/999000111222.html"],
    });

    // 6. Switch primary forwarder + update forwarder quotes (triggers recalculation)
    const setPrimaryRes = await app.request("/api/selection/primary-forwarder", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ forwarderId: createdFwd.forwarderId }),
    });
    expect(setPrimaryRes.status).toBe(200);
    expect(await setPrimaryRes.json()).toEqual({ primaryForwarderId: createdFwd.forwarderId });

    const patchFwdRes = await app.request(`/api/selection/forwarders/${createdFwd.forwarderId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ packingFeeCny: 6 }),
    });
    expect(patchFwdRes.status).toBe(200);

    // 7. In-process SettlementSelectionPricingPort verification: settlement reads supplier cost (40) from selection schema
    const settlementDb = createSchemaDatabase(dbHandle.ctx.pool, "settlement");
    await importOfficialOrderLines(
      settlementDb,
      { storeId: "store-1", storeName: "鞋01" },
      [
        {
          lineId: "SO-SEL-1|G1|SKU-1|Black-CN38",
          sourceRow: 2,
          orderNumber: "SO-SEL-1",
          orderStatus: "待揽收",
          orderCreatedAt: "2026-10-01T00:00:00.000Z",
          requiredAt: "",
          productName: "Shoes",
          productCode: "SHOE-1001",
          spec: "Black-CN38",
          size: "CN38",
          sheinSku: "SKU-1",
          skc: "SKC-1",
          productId: "G1",
          trackingNumber: "TRK-SEL-1",
          packageCode: "",
          currency: "USD",
          expectedIncomeUsd: 21.58,
          consumptionTaxCny: 0,
          fulfillmentServiceFeeCny: 0,
          stockMark: "",
          state: "CA",
          city: "LA",
        },
      ],
      "orders.xlsx",
      "sha-orders-sel-test",
      now,
    );
    await importForwarderReceipts(
      settlementDb,
      [
        {
          receiptId: "9001|SO-SEL-1|TRK-SEL-1",
          forwarderCode: "honglian",
          forwarderName: "弘联",
          sourceRow: 2,
          receivedOn: "2026-10-12",
          receivedLabel: "10月12日",
          internalOrderId: "9001",
          onlineOrderNumber: "SO-SEL-1",
          forwarderProductCode: "SHOE-1001",
          trackingNumber: "TRK-SEL-1",
          shopName: "鞋01",
          declaredPriceUsd: 21.58,
          intlFreightCny: 52.8,
          lastMileCny: 0,
          operationFeeCny: 0,
          packingCny: 2,
          lastMileFreightCny: 0,
          weightKg: 0.4,
        },
      ],
      "ledger.xlsx",
      "10月12日",
      "sha-ledger-sel-test",
      now,
    );

    const profitsRes = await app.request("/api/settlement/order-profits");
    expect(profitsRes.status).toBe(200);
    const profitsBody = (await profitsRes.json()) as {
      orders: Array<{
        orderNumber: string;
        supplierPriceCny: number | null;
      }>;
    };
    expect(profitsBody.orders[0]).toMatchObject({
      orderNumber: "SO-SEL-1",
      supplierPriceCny: 40,
    });

    // 8. Delete selection + bulk delete
    const deleteRes = await app.request(`/api/selection/product-selections/${selectionId}`, {
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(200);
    expect(await deleteRes.json()).toEqual({ deleted: 1, selectionIds: [selectionId] });
  });
});
