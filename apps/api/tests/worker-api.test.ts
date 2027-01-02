import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../src/app.js";
import { createSchemaDatabase } from "../src/db/schema-db.js";
import { persistCollectedProduct } from "../src/modules/collection/collected-product-store.js";
import { createInProcessPublishingCollectionPort } from "../src/modules/publishing/ports.js";
import { confirmPublication } from "../src/modules/publishing/publication-lifecycle.js";
import {
  dispatchPlatformProduct,
  getPlatformProduct,
  savePlatformProductRevision,
} from "../src/modules/publishing/platform-products.js";
import { saveTargetStoreRuleVersion } from "../src/modules/publishing/target-store.js";
import { createIsolatedTestDatabase } from "./helpers/test-db.js";

describe("Worker & Control-Plane HTTP API", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-worker-api-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_worker_api_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  test("executes full job lifecycle: enqueue -> claim -> media upload -> pause -> resume -> complete", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "cp-token",
      internalApiToken: "internal-token",
    });

    const cpHeaders = {
      "content-type": "application/json",
      Authorization: "Bearer cp-token",
    };
    const workerHeaders = {
      "content-type": "application/json",
      "x-internal-token": "internal-token",
    };

    // 1. Heartbeat
    const hbRes = await app.request("/api/worker/heartbeat", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        workerId: "mac-agent-01",
        capabilities: ["1688", "ziniao"],
        status: "idle",
      }),
    });
    expect(hbRes.status).toBe(200);

    // 2. Control plane enqueues job
    const enqueueRes = await app.request("/api/control-plane/jobs", {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({
        type: "collection.1688.fetch",
        capability: "1688",
        payload: { url: "https://detail.1688.com/offer/999.html" },
      }),
    });
    expect(enqueueRes.status).toBe(201);
    const { job: createdJob } = (await enqueueRes.json()) as { job: { id: string } };

    // 3. Worker claims job
    const claimRes = await app.request("/api/worker/jobs/claim", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        workerId: "mac-agent-01",
        capabilities: ["1688", "ziniao"],
        leaseSeconds: 120,
      }),
    });
    expect(claimRes.status).toBe(200);
    const { job: claimedJob } = (await claimRes.json()) as { job: { id: string; status: string } };
    expect(claimedJob.id).toBe(createdJob.id);
    expect(claimedJob.status).toBe("running");

    // 4. Worker uploads screenshot media
    const form = new FormData();
    form.set("scope", "checkpoints");
    form.set("file", new File([new Uint8Array([137, 80, 78, 71])], "captcha.png", { type: "image/png" }));
    const uploadRes = await app.request("/api/worker/media/upload", {
      method: "POST",
      headers: { "x-internal-token": "internal-token" },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as {
      mediaId: string;
      url: string;
      sizeBytes: number;
    };
    expect(uploaded.sizeBytes).toBe(4);

    // 5. Read uploaded media back
    const readRes = await app.request(uploaded.url, {
      headers: { "x-internal-token": "internal-token" },
    });
    expect(readRes.status).toBe(200);
    expect(readRes.headers.get("content-type")).toBe("image/png");
    expect((await readRes.arrayBuffer()).byteLength).toBe(4);

    // 6. Worker pauses for captcha auth
    const pauseRes = await app.request(`/api/worker/jobs/${createdJob.id}/progress`, {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        workerId: "mac-agent-01",
        status: "paused_auth",
        checkpoint: {
          reason: "1688 slider captcha",
          screenshotMediaId: uploaded.mediaId,
        },
      }),
    });
    expect(pauseRes.status).toBe(200);

    // 7. Control plane resumes job
    const resumeRes = await app.request(`/api/control-plane/jobs/${createdJob.id}/resume`, {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({ note: "solved manually" }),
    });
    expect(resumeRes.status).toBe(200);

    // 8. Worker re-claims and completes
    const reclaimRes = await app.request("/api/worker/jobs/claim", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        workerId: "mac-agent-01",
        capabilities: ["1688"],
      }),
    });
    expect(reclaimRes.status).toBe(200);

    const completeRes = await app.request(`/api/worker/jobs/${createdJob.id}/complete`, {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        workerId: "mac-agent-01",
        result: { productId: "p-999" },
      }),
    });
    expect(completeRes.status).toBe(200);
    const { job: completed } = (await completeRes.json()) as { job: { status: string } };
    expect(completed.status).toBe("succeeded");

    const cpHealth = await app.request("/api/control-plane/health", {
      headers: { Authorization: "Bearer cp-token" },
    });
    expect(cpHealth.status).toBe(200);
    const healthJson = (await cpHealth.json()) as {
      workers: Array<{ workerId: string }>;
      counts: { pausedAuth: number; queued: number };
    };
    expect(healthJson.workers).toHaveLength(1);
    expect(healthJson.counts.pausedAuth).toBe(0);
    expect(healthJson.counts.queued).toBe(0);
  });

  test("submits collected product via /api/worker/collection/products and persists to collection schema", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "cp-token",
      internalApiToken: "internal-token",
    });

    const cpHeaders = {
      "content-type": "application/json",
      Authorization: "Bearer cp-token",
    };
    const workerHeaders = {
      "content-type": "application/json",
      "x-internal-token": "internal-token",
    };

    const validPngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x04, 0x00,
      0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
      0xae, 0x42, 0x60, 0x82,
    ]);

    const imgForm = new FormData();
    imgForm.set("scope", "collection-media");
    imgForm.set("file", new File([validPngBytes], "main.png", { type: "image/png" }));
    const imgUpload = await app.request("/api/worker/media/upload", {
      method: "POST",
      headers: { "x-internal-token": "internal-token" },
      body: imgForm,
    });
    expect(imgUpload.status).toBe(201);
    const { mediaId: imgMediaId } = (await imgUpload.json()) as { mediaId: string };

    const evForm = new FormData();
    evForm.set("scope", "collection-evidence");
    evForm.set("file", new File(["<html><body><h1>Women Shoes</h1></body></html>"], "evidence.html", { type: "text/html" }));
    const evUpload = await app.request("/api/worker/media/upload", {
      method: "POST",
      headers: { "x-internal-token": "internal-token" },
      body: evForm,
    });
    expect(evUpload.status).toBe(201);
    const { mediaId: evMediaId } = (await evUpload.json()) as { mediaId: string };

    // Create a collection batch with 1 item
    const batchRes = await app.request("/api/collection/batches", {
      method: "POST",
      headers: {
        ...cpHeaders,
        "idempotency-key": "worker-col-batch-1",
      },
      body: JSON.stringify({
        urls: ["https://detail.1688.com/offer/88887777.html"],
      }),
    });
    expect(batchRes.status).toBe(201);
    const { batchId } = (await batchRes.json()) as { batchId: string };

    const batchReadRes = await app.request(`/api/worker/collection/batches/${batchId}`, {
      headers: { "x-internal-token": "internal-token" },
    });
    expect(batchReadRes.status).toBe(200);
    const { batch } = (await batchReadRes.json()) as {
      batch: { items: Array<{ itemId: string }> };
    };
    const itemId = batch.items[0]!.itemId;

    const submitPayload = {
      itemId,
      platform: "1688",
      submittedUrl: "https://detail.1688.com/offer/88887777.html",
      parserVersion: "1688-product-page-1.6.0",
      product: {
        productId: "88887777",
        canonicalUrl: "https://detail.1688.com/offer/88887777.html",
        title: { language: "zh-CN", text: "秋季女鞋高跟单鞋" },
        standardCategoryId: "women-shoes.pumps",
        attributes: [{ name: "货号", value: "WS-100" }],
        variants: {
          axes: [{ code: "source-1", name: "颜色", values: [{ valueId: "1-1", label: "黑色" }] }],
          skus: [
            {
              sourceSkuId: "sku-1001",
              enabled: true,
              selections: [{ axisCode: "source-1", valueId: "1-1" }],
              mediaCandidateIndexes: [0],
            },
          ],
        },
        priceCandidates: [{ amount: "55.00", currency: "CNY", executable: true, discounted: false }],
        mediaCandidates: [
          {
            url: "https://cbu01.alicdn.com/img/main.png",
            role: "main",
            width: 1024,
            height: 1024,
            mimeType: "image/png",
            mediaId: imgMediaId,
            logicalId: "main",
          },
        ],
        rawEvidenceMediaId: evMediaId,
        rawEvidenceKind: "html",
        rawEvidenceMimeType: "text/html; charset=utf-8",
        rawEvidenceExtension: "html",
      },
    };

    const submitRes = await app.request("/api/worker/collection/products", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify(submitPayload),
    });
    expect(submitRes.status).toBe(200);
    const saved = (await submitRes.json()) as { sourceProductId: string; duplicate: boolean };
    expect(saved.duplicate).toBe(false);
    expect(saved.sourceProductId).toBeTruthy();

    const batchAfterRes = await app.request(`/api/collection/batches/${batchId}`, {
      headers: { Authorization: "Bearer cp-token" },
    });
    expect(batchAfterRes.status).toBe(200);
    const batchAfter = (await batchAfterRes.json()) as {
      items: Array<{ status: string; sourceProductId: string | null }>;
    };
    expect(batchAfter.items[0]?.status).toBe("succeeded");
    expect(batchAfter.items[0]?.sourceProductId).toBe(saved.sourceProductId);

    // Resubmitting same platform product returns duplicate: true
    const dupRes = await app.request("/api/worker/collection/products", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify(submitPayload),
    });
    expect(dupRes.status).toBe(200);
    const dupSaved = (await dupRes.json()) as { sourceProductId: string; duplicate: boolean };
    expect(dupSaved).toEqual({ sourceProductId: saved.sourceProductId, duplicate: true });
  });

  test("handles /api/worker/publishing/batch-prepare, attempts/:id, and step-result persistence", async () => {
    const publishingDataDir = await mkdtemp(join(tmpdir(), "eca-worker-pub-data-"));
    try {
      const now = new Date("2026-12-25T10:00:00.000Z");
      const app = createApiApp({
        dbCtx: dbHandle.ctx,
        mediaDir,
        publishingDataDir,
        controlPlaneToken: "cp-token",
        internalApiToken: "internal-token",
        now: () => now,
      });
      const cpHeaders = {
        "content-type": "application/json",
        Authorization: "Bearer cp-token",
      };
      const workerHeaders = {
        "content-type": "application/json",
        "x-internal-token": "internal-token",
      };

      // 1. batch-prepare validates request cleanly (unconfirmed -> 400)
      const unconfirmedRes = await app.request("/api/worker/publishing/batch-prepare", {
        method: "POST",
        headers: workerHeaders,
        body: JSON.stringify({
          idempotencyKey: "worker-pub-unconfirmed",
          body: { platform: "shein-us-marketplace", drafts: [], storeIds: [] },
        }),
      });
      expect(unconfirmedRes.status).toBe(400);

      // 2. Seed store, collected product, claimed draft, dispatched placement & publication attempt
      const storeRes = await app.request("/api/publishing/target-stores", {
        method: "POST",
        headers: { ...cpHeaders, "idempotency-key": "worker-pub-store-1" },
        body: JSON.stringify({
          name: "Worker Pub Store",
          platform: "shein-us-marketplace",
          platformStoreId: "shein-worker-pub-01",
        }),
      });
      expect(storeRes.status).toBe(201);
      const { storeId } = (await storeRes.json()) as { storeId: string };

      const publishingDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");
      const collectionDb = createSchemaDatabase(dbHandle.ctx.pool, "collection");
      const storeDb = createSchemaDatabase(dbHandle.ctx.pool, "store");

      await publishingDb.execute(
        `UPDATE target_stores SET connection_status = 'connected' WHERE store_id = $1`,
        [storeId],
      );
      await storeDb.execute(
        `
          INSERT INTO store_browser_bindings (
            store_id, provider, external_store_id, external_store_name, verified_at
          ) VALUES ($1, 'ziniao', 'zn-ext-worker-1', 'Ziniao Worker Store', $2)
        `,
        [storeId, now.toISOString()],
      );
      await saveTargetStoreRuleVersion(
        publishingDb,
        storeId,
        "2001",
        {
          parserVersion: "shein-test-v1",
          categories: [{ id: "2001", label: "Pumps" }],
          fields: [],
        },
        now,
      );

      const png = Uint8Array.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x04, 0x00,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
        0xae, 0x42, 0x60, 0x82,
      ]);
      const collected = await persistCollectedProduct(collectionDb, mediaDir, {
        platform: "1688",
        submittedUrl: "https://detail.1688.com/offer/77776666.html",
        parserVersion: "1688-v1",
        now,
        captured: {
          productId: "77776666",
          canonicalUrl: "https://detail.1688.com/offer/77776666.html",
          title: { language: "zh-CN", text: "Worker发布测试女鞋" },
          standardCategoryId: "women-shoes.pumps",
          attributes: [{ name: "重量", value: "500g" }],
          variants: {
            axes: [],
            skus: [{ sourceSkuId: "sku-wp-1", enabled: true, selections: [] }],
          },
          priceCandidates: [{ amount: "45", currency: "CNY", executable: true }],
          mediaCandidates: [
            {
              url: "https://cbu01.alicdn.com/wp-main.png",
              role: "main",
              width: 1024,
              height: 1024,
              mimeType: "image/png",
              body: png,
            },
          ],
          rawEvidence: new TextEncoder().encode("<html></html>"),
        },
      });

      const claimRes = await app.request("/api/publishing/platform-drafts/claims", {
        method: "POST",
        headers: { ...cpHeaders, "idempotency-key": "worker-pub-claim-1" },
        body: JSON.stringify({
          sourceProductIds: [collected.sourceProductId],
          platform: "shein-us-marketplace",
        }),
      });
      expect(claimRes.status).toBe(201);
      const claimData = (await claimRes.json()) as {
        items: Array<{ platformProductId: string }>;
      };
      const draftId = claimData.items[0]!.platformProductId;
      const product = await getPlatformProduct(publishingDb, draftId);
      const savedRev = (await savePlatformProductRevision(
        publishingDb,
        draftId,
        {
          ...(product.content as Record<string, unknown>),
          categoryId: "2001",
          productCode: { value: "WP-001", source: "manual" },
          title: { value: "Women Pumps Worker Test", source: "manual" },
        },
        now,
      )) as { revisionId: string };

      const dispatched = await dispatchPlatformProduct(
        publishingDb,
        draftId,
        { storeId, categoryId: "2001", revisionId: savedRev.revisionId },
        "worker-pub-dispatch-1",
        now,
        publishingDataDir,
        createInProcessPublishingCollectionPort({ collectionDb, mediaDir }),
      );
      const snapshotDraftId = (dispatched.items[0] as { draftId: string }).draftId;
      const { attemptId } = await confirmPublication(
        publishingDb,
        snapshotDraftId,
        "worker-pub-confirm-1",
        { confirmed: true, openEditor: true },
        now,
      );

      // 3. GET /api/worker/publishing/attempts/:attemptId
      const getAttemptRes = await app.request(`/api/worker/publishing/attempts/${attemptId}`, {
        headers: { "x-internal-token": "internal-token" },
      });
      expect(getAttemptRes.status).toBe(200);
      const { attempt } = (await getAttemptRes.json()) as {
        attempt: {
          attemptId: string;
          storeId: string;
          externalStoreId: string | null;
          externalStoreName: string | null;
          categoryId: string;
          productCode: string;
          isOpenApi: boolean;
        };
      };
      expect(attempt).toMatchObject({
        attemptId,
        storeId,
        externalStoreId: "zn-ext-worker-1",
        externalStoreName: "Ziniao Worker Store",
        categoryId: "2001",
        productCode: "WP-001",
        isOpenApi: false,
      });

      // 4. POST /api/worker/publishing/attempts/:attemptId/step-result
      const step1Res = await app.request(
        `/api/worker/publishing/attempts/${attemptId}/step-result`,
        {
          method: "POST",
          headers: workerHeaders,
          body: JSON.stringify({
            step: "editor_binding",
            status: "succeeded",
            binding: {
              externalStoreId: "zn-ext-worker-1",
              platformStoreId: "shein-worker-pub-01",
              targetId: "ziniao:zn-ext-worker-1",
              revisionId: savedRev.revisionId,
              productCode: "WP-001",
            },
            evidence: { url: "https://sellerhub.shein.com/#/product/add" },
          }),
        },
      );
      expect(step1Res.status).toBe(200);
      expect(await step1Res.json()).toEqual({
        attemptId,
        step: "editor_binding",
        status: "filling",
      });

      const stepPauseRes = await app.request(
        `/api/worker/publishing/attempts/${attemptId}/step-result`,
        {
          method: "POST",
          headers: workerHeaders,
          body: JSON.stringify({
            step: "basic_information",
            status: "paused_auth",
            reason: "ziniao_login_required",
          }),
        },
      );
      expect(stepPauseRes.status).toBe(200);
      expect(await stepPauseRes.json()).toEqual({
        attemptId,
        step: "basic_information",
        status: "awaiting_connection",
      });

      const stepSyncRes = await app.request(
        `/api/worker/publishing/attempts/${attemptId}/step-result`,
        {
          method: "POST",
          headers: workerHeaders,
          body: JSON.stringify({
            step: "status_sync",
            status: "published",
            platformProductId: "SPU-999888",
            evidence: { published: true },
          }),
        },
      );
      expect(stepSyncRes.status).toBe(200);
      expect(await stepSyncRes.json()).toEqual({
        attemptId,
        step: "status_sync",
        status: "published",
      });

      const attemptViewRes = await app.request(
        `/api/publishing/publication-attempts/${attemptId}`,
        { headers: { Authorization: "Bearer cp-token" } },
      );
      expect(attemptViewRes.status).toBe(200);
      expect(await attemptViewRes.json()).toMatchObject({
        attemptId,
        status: "published",
        platformProductId: "SPU-999888",
        browserBinding: {
          externalStoreId: "zn-ext-worker-1",
          targetId: "ziniao:zn-ext-worker-1",
        },
      });
    } finally {
      await rm(publishingDataDir, { recursive: true, force: true });
    }
  });

  test("supports logistics worker sync/ingest/node, inbound export base64, bind-context, and refresh waybills", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "cp-token",
      internalApiToken: "internal-token",
    });
    const cpHeaders = { authorization: "Bearer cp-token" };
    const workerHeaders = {
      "x-internal-token": "internal-token",
      "content-type": "application/json",
    };
    const logisticsDb = createSchemaDatabase(dbHandle.ctx.pool, "logistics");
    await logisticsDb.execute("INSERT INTO platform.workers(worker_id, capabilities) VALUES ('logistics-test', ARRAY['shopmell'])");
    const syncRunRes = await app.request("/api/logistics/sync-runs", {
      method: "POST",
      headers: cpHeaders,
    });
    expect(syncRunRes.status).toBe(202);
    const { runId } = (await syncRunRes.json()) as { runId: string };

    const prepareRes = await app.request(`/api/worker/logistics/sync-runs/${runId}/prepare`, {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({ startFromNodeKey: "collect_miaoshou" }),
    });
    expect(prepareRes.status).toBe(200);
    const prepareBody = (await prepareRes.json()) as {
      started: boolean;
      settings: { shopmellHeadless: boolean };
      miaoshouSourceMode: string;
    };
    expect(prepareBody.started).toBe(true);
    expect(typeof prepareBody.settings.shopmellHeadless).toBe("boolean");

    const ingestRes = await app.request(`/api/worker/logistics/sync-runs/${runId}/ingest-miaoshou`, {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        records: [
          {
            orderNo: "GSU-TEST-1001",
            purchaseNos: ["PO-TEST-1001"],
            quantity: 2,
            carrier: "YTO",
            tracking: "YT1234567890",
          },
        ],
      }),
    });
    expect(ingestRes.status).toBe(200);
    const ingested = (await ingestRes.json()) as {
      counts: { sourceCount: number; pendingCount: number };
      export?: { exportId: string; fileContentBase64: string; rowCount: number };
    };
    expect(ingested.counts.sourceCount).toBe(1);
    expect(ingested.counts.pendingCount).toBe(1);
    expect(ingested.export?.rowCount).toBe(1);
    const exportId = ingested.export!.exportId;

    const exportRes = await app.request(`/api/worker/logistics/inbound-exports/${exportId}`, {
      method: "GET",
      headers: { "x-internal-token": "internal-token" },
    });
    expect(exportRes.status).toBe(200);
    const exportBody = (await exportRes.json()) as {
      export: { exportId: string; rowCount: number };
      fileContentBase64: string;
      settings: { shopmellHeadless: boolean };
    };
    const resumed = await app.request(`/api/worker/logistics/sync-runs/${runId}/prepare`, {
      method: "POST", headers: workerHeaders, body: JSON.stringify({ startFromNodeKey: "collect_miaoshou" }),
    });
    expect(await resumed.json()).toMatchObject({ existingExport: { exportId } });
    expect(exportBody.export.exportId).toBe(exportId);
    expect(exportBody.fileContentBase64.length).toBeGreaterThan(20);

    const nodeRes = await app.request(`/api/worker/logistics/sync-runs/${runId}/node`, {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        nodeKey: "bind_shopmell_products",
        status: "completed",
        processedCount: 1,
        totalCount: 1,
        summary: "bound 1",
        bindResults: {
          exportId,
          items: [
            {
              orderNo: "GSU-TEST-1001",
              orderSku: "SPU123-Black-38",
              spu: "SPU123",
              matchedSku0: "SPU123_black_38",
              matchedSpsku: "SP-001",
              status: "bound",
              detail: "ok",
            },
          ],
          fulfillSummary: "fulfilled 1",
        },
        exportImportStatus: {
          exportId,
          status: "imported",
          detail: "imported ok",
        },
      }),
    });
    expect(nodeRes.status).toBe(200);

    const bindCtxRes = await app.request("/api/worker/logistics/bind-context", {
      method: "GET",
      headers: { "x-internal-token": "internal-token" },
    });
    expect(bindCtxRes.status).toBe(200);
    const bindCtx = (await bindCtxRes.json()) as {
      historicalColorPairs: Array<{ orderSku: string; matchedSku0: string }>;
    };
    expect(
      bindCtx.historicalColorPairs.some((p) => p.matchedSku0 === "SPU123_black_38"),
    ).toBe(true);

    const duplicate = await app.request(`/api/worker/logistics/sync-runs/${runId}/node`, {
      method: "POST", headers: workerHeaders, body: JSON.stringify({
        nodeKey: "import_shopmell_inbound", status: "running", exportImportStatus: { exportId, status: "importing" },
      }),
    });
    expect(duplicate.status).toBe(409);
    await logisticsDb.execute("UPDATE logistics_sync_runs SET status = 'completed' WHERE run_id = $1", [runId]);
    const refreshRes = await app.request("/api/logistics/refresh-runs", {
      method: "POST",
      headers: cpHeaders,
    });
    expect(refreshRes.status).toBe(202);
    const { refreshId } = (await refreshRes.json()) as { refreshId: string };

    const refreshPrepRes = await app.request(
      `/api/worker/logistics/refresh-runs/${refreshId}/prepare`,
      {
        method: "POST",
        headers: workerHeaders,
        body: JSON.stringify({
          freshRecords: [
            {
              orderNo: "GSU-TEST-1001",
              purchaseNos: ["PO-TEST-1001"],
              quantity: 2,
              carrier: "SF",
              tracking: "SF9999999999",
            },
          ],
        }),
      },
    );
    expect(refreshPrepRes.status).toBe(200);
    const refreshPrep = (await refreshPrepRes.json()) as {
      needsBrowserMiaoshou: boolean;
      counts: { updatedOrderCount: number };
      shopmellUpdates: Array<{ orderNo: string; tracking: string }>;
    };
    expect(refreshPrep.needsBrowserMiaoshou).toBe(false);
    expect(refreshPrep.counts.updatedOrderCount).toBe(1);
    expect(refreshPrep.shopmellUpdates).toHaveLength(1);

    const applyRes = await app.request(
      `/api/worker/logistics/refresh-runs/${refreshId}/apply-waybills`,
      {
        method: "POST",
        headers: workerHeaders,
        body: JSON.stringify({
          results: [
            {
              orderNo: "GSU-TEST-1001",
              status: "synced",
              planNo: "PLAN-888",
              detail: "updated tracking",
            },
          ],
        }),
      },
    );
    expect(applyRes.status).toBe(200);
    expect(await applyRes.json()).toEqual({ shopmellUpdatedCount: 1, errorCount: 0 });

    const link = await logisticsDb.queryOne<{ planNo: string }>(
      `SELECT shopmell_plan_no AS "planNo" FROM logistics_order_links WHERE order_no = $1`,
      ["GSU-TEST-1001"],
    );
    expect(link?.planNo).toBe("PLAN-888");
  });

  test("executes selection radar commands via /api/worker/selection/radar/execute with liveAnalysis persistence", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "cp-token",
      internalApiToken: "internal-token",
    });
    const workerHeaders = {
      "x-internal-token": "internal-token",
      "content-type": "application/json",
    };

    const refreshRes = await app.request("/api/worker/selection/radar/execute", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        method: "POST",
        path: "/v2/radar/signals/refresh",
        body: {
          strategyPackId: "shein-us-women-shoes",
          mode: "live_store",
          storeId: "zn-store-1",
          liveAnalysis: {
            popular: [
              {
                rankingType: "popular",
                keyword: "platform sandals",
                rank: 1,
                searchPopularity: "12000",
                searchGrowthRate: "45%",
              },
            ],
            fastGrowing: [
              {
                rankingType: "fast_growing",
                keyword: "mesh ballet flats",
                rank: 2,
                searchPopularity: "8000",
                searchGrowthRate: "120%",
              },
            ],
          },
        },
      }),
    });
    expect(refreshRes.status).toBe(200);
    const refreshPayload = (await refreshRes.json()) as {
      status: number;
      body: {
        snapshot: { itemCount: number; status: string };
        nicheCount: number;
      };
    };
    expect(refreshPayload.status).toBe(200);
    expect(refreshPayload.body.snapshot.itemCount).toBe(2);
    expect(refreshPayload.body.snapshot.status).toBe("completed");
    expect(refreshPayload.body.nicheCount).toBeGreaterThanOrEqual(1);

    const inspectRes = await app.request("/api/worker/selection/radar/execute", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        method: "POST",
        path: "/v2/radar/watchlist/inspect",
        body: { strategyPackId: "shein-us-women-shoes" },
      }),
    });
    expect(inspectRes.status).toBe(200);
    const inspectPayload = (await inspectRes.json()) as {
      status: number;
      body: { strategyPackId: string };
    };
    expect(inspectPayload.status).toBe(200);
    expect(inspectPayload.body.strategyPackId).toBe("shein-us-women-shoes");

    const invalidRes = await app.request("/api/worker/selection/radar/execute", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        method: "POST",
        path: "/v1/other",
        body: {},
      }),
    });
    expect(invalidRes.status).toBe(400);
  });

  test("GET /api/worker/logistics/product-creation/:spu returns selectionCandidates with supplierPriceCny and parsed backup URLs", async () => {
    const collectionDb = createSchemaDatabase(dbHandle.ctx.pool, "collection");
    const selectionDb = createSchemaDatabase(dbHandle.ctx.pool, "selection");
    const spu = "782708604462";
    const nowIso = new Date().toISOString();

    await collectionDb.execute(
      `
        INSERT INTO source_products (
          source_product_id, archived, platform, platform_product_id,
          canonical_url, submitted_url, parser_version, title_language,
          title_text, attributes_json, purchase_price_json,
          variant_axes_json, skus_json, quality_issues_json,
          collected_at, created_at, updated_at
        ) VALUES (
          $1, 0, '1688', $2,
          $3, $3, 'test-v1', 'zh-CN',
          $4, '[]', NULL,
          '[]', '[]', '[]',
          $5, $5, $5
        )
        ON CONFLICT (source_product_id) DO NOTHING
      `,
      [
        "sp-test-782708604462",
        spu,
        `https://detail.1688.com/offer/${spu}.html`,
        "Test Shoes 782708604462",
        nowIso,
      ],
    );

    await selectionDb.execute(
      `
        INSERT INTO product_selections (
          selection_id, category, product_code, supplier_product_url,
          supplier_price_cny, shipping_cost_cny, weight_kg,
          competitor_product_url, competitor_price_usd,
          backup_supplier_product_urls_json,
          parameters_json, calculations_json, recommendation_json,
          decision, idempotency_key, request_sha256,
          created_at, updated_at
        ) VALUES (
          $1, 'women_shoes', $2, $3,
          46.8, 0, 0.5,
          'https://us.shein.com/test-p-1.html', 29.99,
          $4,
          '{}', '{}', '{}',
          'selected', $5, $6,
          $7, $7
        )
        ON CONFLICT (selection_id) DO NOTHING
      `,
      [
        "sel-test-782708604462",
        spu,
        `https://detail.1688.com/offer/${spu}.html`,
        JSON.stringify(["https://detail.1688.com/offer/782708604499.html", ""]),
        "idem-test-782708604462",
        "sha-test-782708604462",
        nowIso,
      ],
    );

    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "cp-token",
      internalApiToken: "internal-token",
    });

    const res = await app.request(`/api/worker/logistics/product-creation/${spu}`, {
      method: "GET",
      headers: { "x-internal-token": "internal-token" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      offer: { source: { productId: string }; purchasePrice: unknown };
      selectionCandidates: Array<{
        selectionId: string;
        decision: string;
        productCode: string;
        supplierProductUrl: string;
        supplierPriceCny: number;
        backupSupplierProductUrls: string[];
      }>;
    };
    expect(body.offer.source.productId).toBe(spu);
    expect(body.offer.purchasePrice).toBeNull();
    expect(body.selectionCandidates).toHaveLength(1);
    expect(body.selectionCandidates[0]).toEqual({
      selectionId: "sel-test-782708604462",
      decision: "selected",
      productCode: spu,
      supplierProductUrl: `https://detail.1688.com/offer/${spu}.html`,
      supplierPriceCny: 46.8,
      backupSupplierProductUrls: ["https://detail.1688.com/offer/782708604499.html"],
    });
  });

  test("rejects stale running progress updates after a job transitions to paused_auth", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "cp-token",
      internalApiToken: "internal-token",
    });

    const enqRes = await app.request("/api/control-plane/jobs", {
      method: "POST",
      headers: {
        authorization: "Bearer cp-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        type: "collection.connect",
        capability: "aliexpress",
        payload: { platform: "aliexpress" },
      }),
    });
    expect(enqRes.status).toBe(201);
    const { job } = (await enqRes.json()) as { job: { id: string } };

    const claimRes = await app.request("/api/worker/jobs/claim", {
      method: "POST",
      headers: {
        "x-internal-token": "internal-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        workerId: "worker-stale-race",
        capabilities: ["aliexpress"],
        leaseSeconds: 60,
      }),
    });
    expect(claimRes.status).toBe(200);
    const claimed = (await claimRes.json()) as { job: { id: string } | null };
    expect(claimed.job?.id).toBe(job.id);

    const pauseRes = await app.request(`/api/worker/jobs/${job.id}/progress`, {
      method: "POST",
      headers: {
        "x-internal-token": "internal-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        workerId: "worker-stale-race",
        status: "paused_auth",
        checkpoint: {
          code: "captcha_required",
          reason: "Captcha required",
        },
      }),
    });
    expect(pauseRes.status).toBe(200);

    const staleRes = await app.request(`/api/worker/jobs/${job.id}/progress`, {
      method: "POST",
      headers: {
        "x-internal-token": "internal-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        workerId: "worker-stale-race",
        status: "running",
        leaseSeconds: 60,
      }),
    });
    expect(staleRes.status).toBe(409);

    const getRes = await app.request(`/api/control-plane/jobs/${job.id}`, {
      headers: { authorization: "Bearer cp-token" },
    });
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as { job: { status: string } };
    expect(fetched.job.status).toBe("paused_auth");
  });

  test("supports SHA-256 media precheck, ETag 304 caching, and long-poll job wakeup", async () => {
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      controlPlaneToken: "cp-token",
      internalApiToken: "internal-token",
    });
    const cpHeaders = {
      "content-type": "application/json",
      authorization: "Bearer cp-token",
    };
    const workerHeaders = {
      "content-type": "application/json",
      "x-internal-token": "internal-token",
    };

    // Upload a unique blob
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const form = new FormData();
    form.set("scope", "precheck-test");
    form.set("file", new File([bytes], "blob.bin", { type: "application/octet-stream" }));
    const uploadRes = await app.request("/api/worker/media/upload", {
      method: "POST",
      headers: { "x-internal-token": "internal-token" },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as {
      mediaId: string;
      sha256: string;
      url: string;
    };

    // Deduplicate identical upload
    const dupForm = new FormData();
    dupForm.set("scope", "precheck-test");
    dupForm.set("file", new File([bytes], "blob-copy.bin", { type: "application/octet-stream" }));
    const dupUploadRes = await app.request("/api/worker/media/upload", {
      method: "POST",
      headers: { "x-internal-token": "internal-token" },
      body: dupForm,
    });
    expect(dupUploadRes.status).toBe(201);
    const dupUploaded = (await dupUploadRes.json()) as { mediaId: string };
    expect(dupUploaded.mediaId).toBe(uploaded.mediaId);

    // Precheck finds existing hash and ignores missing hash
    const missingHash = "0".repeat(64);
    const checkRes = await app.request("/api/worker/media/check", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({ hashes: [uploaded.sha256, missingHash] }),
    });
    expect(checkRes.status).toBe(200);
    const checked = (await checkRes.json()) as { existing: Record<string, { mediaId: string }> };
    expect(checked.existing[uploaded.sha256]?.mediaId).toBe(uploaded.mediaId);
    expect(checked.existing[missingHash]).toBeUndefined();

    // Streaming GET returns ETag & immutable cache header; If-None-Match returns 304
    const getMedia = await app.request(uploaded.url, {
      headers: { "x-internal-token": "internal-token" },
    });
    expect(getMedia.status).toBe(200);
    expect(getMedia.headers.get("etag")).toBe(`"${uploaded.sha256}"`);
    expect(getMedia.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    await getMedia.arrayBuffer();

    const notModified = await app.request(uploaded.url, {
      headers: {
        "x-internal-token": "internal-token",
        "if-none-match": `"${uploaded.sha256}"`,
      },
    });
    expect(notModified.status).toBe(304);

    // Long-poll wakes up immediately when a matching job is enqueued
    const claimPromise = app.request("/api/worker/jobs/claim", {
      method: "POST",
      headers: workerHeaders,
      body: JSON.stringify({
        workerId: "long-poll-worker",
        capabilities: ["ziniao"],
        leaseSeconds: 60,
        waitMs: 5_000,
      }),
    });
    await new Promise((r) => setTimeout(r, 80));
    const enqueueRes = await app.request("/api/control-plane/jobs", {
      method: "POST",
      headers: cpHeaders,
      body: JSON.stringify({
        type: "store.verify_connection",
        capability: "ziniao",
        payload: { storeId: "store-lp" },
      }),
    });
    expect(enqueueRes.status).toBe(201);
    const { job: enqueuedJob } = (await enqueueRes.json()) as { job: { id: string } };

    const claimRes = await claimPromise;
    expect(claimRes.status).toBe(200);
    const { job: claimedJob } = (await claimRes.json()) as { job: { id: string } | null };
    expect(claimedJob?.id).toBe(enqueuedJob.id);
  });
});
