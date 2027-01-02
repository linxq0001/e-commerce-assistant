import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../../src/app.js";
import { createSchemaDatabase } from "../../../src/db/schema-db.js";
import { platformJobs } from "../../../src/db/schema/platform.js";
import { persistCollectedProduct } from "../../../src/modules/collection/collected-product-store.js";
import {
  createInProcessPublishingCollectionPort,
  createInProcessPublishingSelectionPort,
  createInProcessSelectionPublishingPort,
} from "../../../src/modules/publishing/ports.js";
import { createInProcessSelectionCollectionPort } from "../../../src/modules/selection/ports.js";
import { processProductSelectionPublishing } from "../../../src/modules/selection/product-selection.js";
import { saveTargetStoreRuleVersion } from "../../../src/modules/publishing/target-store.js";
import { createIsolatedTestDatabase } from "../../helpers/test-db.js";

function makePngBytes(): Uint8Array {
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
}

describe("publishing Hono module & in-process cross-module ports", () => {
  let rootDir = "";
  let mediaDir = "";
  let publishingDataDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "eca-pub-"));
    mediaDir = join(rootDir, "collection-media");
    publishingDataDir = join(rootDir, "publishing-data");
    dbHandle = await createIsolatedTestDatabase("eca_publishing_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (rootDir) await rm(rootDir, { recursive: true, force: true });
  });

  test("manages target stores, in-process claims & revisions, selection->publishing bridge, batch-publish queue & backups", async () => {
    const now = new Date("2026-12-24T12:00:00.000Z");
    const app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      publishingDataDir,
      now: () => now,
    });

    // 1. Target store lifecycle + in-process sync to store schema
    const createStoreRes = await app.request("/api/publishing/target-stores", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "pub-store-1",
      },
      body: JSON.stringify({
        name: "US女鞋一店",
        platform: "shein-us-marketplace",
        platformStoreId: "shein-pub-001",
      }),
    });
    expect(createStoreRes.status).toBe(201);
    const createdStore = (await createStoreRes.json()) as {
      storeId: string;
      idempotent: boolean;
    };
    expect(createdStore.idempotent).toBe(false);

    // Verify synced to /api/stores in-process
    const mainStoresRes = await app.request("/api/stores");
    expect(mainStoresRes.status).toBe(200);
    const mainStoresBody = (await mainStoresRes.json()) as {
      items: Array<{ storeId: string; platformStoreId: string }>;
    };
    expect(
      mainStoresBody.items.some(
        (s) => s.storeId === createdStore.storeId && s.platformStoreId === "shein-pub-001",
      ),
    ).toBe(true);

    const listTargetRes = await app.request("/api/publishing/target-stores");
    expect(listTargetRes.status).toBe(200);
    const targetStoresBody = (await listTargetRes.json()) as {
      items: Array<{ storeId: string; name: string }>;
    };
    expect(targetStoresBody.items.some((s) => s.storeId === createdStore.storeId)).toBe(true);

    const defaultsRes = await app.request(
      `/api/publishing/target-stores/${createdStore.storeId}/defaults`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ currency: "USD", warehouse: "JFK" }),
      },
    );
    expect(defaultsRes.status).toBe(200);

    const modeRes = await app.request(
      `/api/publishing/target-stores/${createdStore.storeId}/submission-mode`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "manual" }),
      },
    );
    expect(modeRes.status).toBe(200);
    expect(await modeRes.json()).toMatchObject({
      storeId: createdStore.storeId,
      submissionMode: "manual",
    });

    const putFirstRes = await app.request(
      `/api/publishing/stores/${createdStore.storeId}/first-listing`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      },
    );
    expect(putFirstRes.status).toBe(200);

    const getFirstRes = await app.request(
      `/api/publishing/stores/${createdStore.storeId}/first-listing`,
    );
    expect(getFirstRes.status).toBe(200);
    expect(await getFirstRes.json()).toEqual({ enabled: true, immediateListing: true });

    // 2. Persist shared collected products in collection schema + mediaDir -> claim & revise draft via /api/publishing
    const collectionDb = createSchemaDatabase(dbHandle.ctx.pool, "collection");
    const png = makePngBytes();
    const collected1 = await persistCollectedProduct(collectionDb, mediaDir, {
      platform: "1688",
      submittedUrl: "https://detail.1688.com/offer/88001122.html",
      parserVersion: "1688-v1",
      now,
      captured: {
        productId: "88001122",
        canonicalUrl: "https://detail.1688.com/offer/88001122.html",
        title: { language: "zh-CN", text: "2026厚底切尔西短靴女" },
        standardCategoryId: "women-shoes.boots",
        attributes: [{ name: "重量", value: "520g" }],
        variants: {
          axes: [
            { code: "color", name: "颜色", values: [{ valueId: "c1", label: "黑色" }] },
            { code: "size", name: "尺码", values: [{ valueId: "36", label: "36" }] },
          ],
          skus: [
            {
              sourceSkuId: "sku-pub-1",
              enabled: true,
              selections: [{ axisCode: "color", valueId: "c1" }, { axisCode: "size", valueId: "36" }],
            },
          ],
        },
        priceCandidates: [{ amount: "42", currency: "CNY", executable: true, discounted: false }],
        mediaCandidates: [
          {
            url: "https://cbu01.alicdn.com/pub-test-1.png",
            role: "main",
            width: 1000,
            height: 1000,
            mimeType: "image/png",
            body: png,
          },
        ],
        rawEvidence: new TextEncoder().encode("<html></html>"),
      },
    });

    const claimRes = await app.request("/api/publishing/platform-drafts/claims", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "pub-claim-1",
      },
      body: JSON.stringify({
        sourceProductIds: [collected1.sourceProductId],
        platform: "shein-us-marketplace",
      }),
    });
    expect(claimRes.status).toBe(201);
    const claimBody = (await claimRes.json()) as {
      items: Array<{
        sourceProductId: string;
        platformProductId: string;
        draftId: string;
        version: number;
      }>;
    };
    expect(claimBody.items).toHaveLength(1);
    const claimedId = claimBody.items[0]!.platformProductId;
    expect(claimedId).toBeTruthy();

    const listDraftsRes = await app.request("/api/publishing/platform-drafts");
    expect(listDraftsRes.status).toBe(200);
    const listDraftsBody = (await listDraftsRes.json()) as {
      items: Array<{ platformProductId: string }>;
    };
    expect(listDraftsBody.items.some((d) => d.platformProductId === claimedId)).toBe(true);

    const getDraftRes = await app.request(`/api/publishing/platform-drafts/${claimedId}`);
    expect(getDraftRes.status).toBe(200);
    const draftDetail = (await getDraftRes.json()) as {
      platformProductId: string;
      version: number;
      content: { title: { value?: string; [key: string]: unknown }; [key: string]: unknown };
    };
    expect(draftDetail.version).toBe(1);

    const saveRevRes = await app.request(
      `/api/publishing/platform-drafts/${claimedId}/revisions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...draftDetail.content,
          title: { ...draftDetail.content.title, value: "Updated Chelsea Boots Title" },
        }),
      },
    );
    expect(saveRevRes.status).toBe(201);
    expect(await saveRevRes.json()).toMatchObject({
      platformProductId: claimedId,
      version: 2,
    });

    // 3. In-process Selection -> Publishing claim bridge (zero HTTP calls)
    const collected2 = await persistCollectedProduct(collectionDb, mediaDir, {
      platform: "1688",
      submittedUrl: "https://detail.1688.com/offer/88009900.html",
      parserVersion: "1688-v1",
      now,
      captured: {
        productId: "88009900",
        canonicalUrl: "https://detail.1688.com/offer/88009900.html",
        title: { language: "zh-CN", text: "2026休闲玛丽珍女鞋" },
        standardCategoryId: "women-shoes.flats",
        attributes: [],
        variants: {
          axes: [],
          skus: [{ sourceSkuId: "sku-pub-2", enabled: true, selections: [] }],
        },
        priceCandidates: [{ amount: "38", currency: "CNY", executable: true, discounted: false }],
        mediaCandidates: [
          {
            url: "https://cbu01.alicdn.com/pub-test-2.png",
            role: "main",
            width: 1000,
            height: 1000,
            mimeType: "image/png",
            body: png,
          },
        ],
        rawEvidence: new TextEncoder().encode("<html></html>"),
      },
    });

    const createSelRes = await app.request("/api/selection/product-selections", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "sel-pub-bridge-1",
      },
      body: JSON.stringify({
        category: "women_shoes",
        productCode: "PUB-BRIDGE-01",
        supplierProductUrl: "https://detail.1688.com/offer/88009900.html",
        supplierPriceCny: 38,
        shippingCostCny: 0,
        weightKg: 0.48,
        competitorProductUrl: "https://us.shein.com/Mary-Jane-Flats-p-77889900.html",
        competitorPriceUsd: 27.99,
      }),
    });
    expect(createSelRes.status).toBe(201);
    const createdSel = (await createSelRes.json()) as {
      item: { selectionId: string; collection: { batchId: string } };
    };
    const selectionId = createdSel.item.selectionId;
    const batchId = createdSel.item.collection.batchId;

    // Mark collection item as succeeded with collected2.sourceProductId, then start publishing
    await collectionDb.execute(
      `UPDATE collection_items SET status = 'succeeded', source_product_id = $1 WHERE batch_id = $2`,
      [collected2.sourceProductId, batchId],
    );

    const publishSelRes = await app.request(
      `/api/selection/product-selections/${selectionId}/publish`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ platform: "shein-us-marketplace" }),
      },
    );
    expect(publishSelRes.status).toBe(202);
    expect(await publishSelRes.json()).toMatchObject({
      selectionId,
      publishing: {
        status: "collecting",
        platform: "shein-us-marketplace",
      },
    });

    // Execute in-process Selection -> Publishing background claim tick (zero HTTP calls)
    const selectionDb = createSchemaDatabase(dbHandle.ctx.pool, "selection");
    const publishingDb = createSchemaDatabase(dbHandle.ctx.pool, "publishing");
    const processed = await processProductSelectionPublishing(
      selectionDb,
      now,
      createInProcessSelectionCollectionPort({ collectionDb, appDb: dbHandle.ctx.db, now: () => now }),
      createInProcessSelectionPublishingPort({
        publishingDb,
        dataDir: publishingDataDir,
        collectionPort: createInProcessPublishingCollectionPort({ collectionDb, mediaDir }),
        selectionPort: createInProcessPublishingSelectionPort({ selectionDb }),
        now: () => now,
      }),
    );
    expect(processed).toBe(true);

    const afterPubRes = await app.request(`/api/selection/product-selections/${selectionId}`);
    expect(afterPubRes.status).toBe(200);
    expect(await afterPubRes.json()).toMatchObject({
      selectionId,
      publishing: {
        status: "draft_created",
        platform: "shein-us-marketplace",
        sourceProductId: collected2.sourceProductId,
      },
    });

    const scopedPort = createInProcessSelectionPublishingPort({
      publishingDb, dataDir: publishingDataDir, now: () => now,
      collectionPort: createInProcessPublishingCollectionPort({collectionDb,mediaDir}),
      selectionPort: createInProcessPublishingSelectionPort({selectionDb}),
    });
    const scopedIds = new Set<string>();
    for(let index=0;index<7;index++){
      const storeId = "scope-"+index;
      await publishingDb.execute(`INSERT INTO target_stores(store_id,name,platform,connection_status,created_at)
        VALUES ($1,$1,'shein-us-marketplace','connected',$2)`,[storeId,now.toISOString()]);
      const claim = () => scopedPort.claimPublishingDraft(collected1.sourceProductId,"shein-us-marketplace",
        "test-"+storeId,{storeId,selectionId,offerId:"88001122",quoteUsd:16.42,weightGrams:510});
      const draftId = (await claim()).items[0]!.draftId;
      expect((await claim()).items[0]!.draftId).toBe(draftId);
      const data = await publishingDb.queryOne(`SELECT content_json::jsonb AS content FROM platform_product_revisions
        WHERE platform_product_id=$1`,[draftId]);
      expect(data?.content).toMatchObject({package:{weightGrams:510},defaults:{currency:"USD"},
        skus:[{sourceSkuId:"sku-pub-1",price:{amount:"16.42"}}]});
      scopedIds.add(draftId);
    }
    expect(scopedIds.size).toBe(7);
    expect(scopedIds.has(claimedId)).toBe(false);
    const {confirmPlatformDraftStore} = await import("../../../src/modules/publishing/platform-draft-publication.js");
    const scopedDraftId = [...scopedIds][0]!;
    await expect(confirmPlatformDraftStore(publishingDb,publishingDataDir,undefined,scopedDraftId,
      "r1","scope-0","shein-auto-review:blocked",now)).rejects.toMatchObject({code:"publication_confirmation_required"});

    const template = await publishingDb.queryOne<{id:string}>(`SELECT platform_product_id AS id FROM platform_products
      WHERE shoe_selection_id=$1 AND shoe_store_id=''`,[selectionId]);
    expect(template?.id).toBeTruthy();
    const [first, second, third] = [...scopedIds];
    const stores = [...scopedIds].map((draftId,i)=>({draftId,storeId:"scope-"+i,status:"ready",revisionId:"old"}));
    await selectionDb.execute("UPDATE product_selections SET publishing_result_json=$1 WHERE selection_id=$2",
      [JSON.stringify({kind:"shoe-us-v1",stores}),selectionId]);
    const {getPlatformProduct,savePlatformProductRevision} = await import("../../../src/modules/publishing/platform-products.js");
    const edit = async(id:string,body:object) => savePlatformProductRevision(publishingDb,id,
      {...body,baseRevisionId:(await getPlatformProduct(publishingDb,id)).revisionId},now);
    const read = async(id:string) => (await getPlatformProduct(publishingDb,id)).content;
    await edit(template!.id,{title:{value:"Shared Chelsea Boots"}});
    for(const id of scopedIds)expect((await read(id)).title.value).toBe("Shared Chelsea Boots");
    await edit(first!,{title:{value:"Local Boots"},defaults:{warehouse:"local"},skus:[{sourceSkuId:"sku-pub-1",name:"local-sku"}]});
    const state = await selectionDb.queryOne<{flow:{stores:typeof stores}}>(
      "SELECT publishing_result_json::jsonb AS flow FROM product_selections WHERE selection_id=$1",[selectionId]);
    expect(state?.flow.stores.every(s=>s.status==="draft" && !s.revisionId)).toBe(true);
    state!.flow.stores[1]!.status="published";
    state!.flow.stores[2]!.status="unknown";
    await selectionDb.execute("UPDATE product_selections SET publishing_result_json=$1 WHERE selection_id=$2",
      [JSON.stringify(state!.flow),selectionId]);
    const common={title:{value:"New Chelsea Boots"}, description:{value:"Black boots"},dynamicFields:{heel:{value:"mid"}},
      skus:[{sourceSkuId:"sku-pub-1",enabled:false,price:{amount:"1",confirmed:true}}],defaults:{warehouse:"wrong"}};
    await edit(template!.id,common);
    expect(await read(first!)).toMatchObject({title:{value:"Local Boots"},description:{value:"Black boots"},
      dynamicFields:{heel:{value:"mid"}},defaults:{warehouse:"local"},skus:[{enabled:false,name:"local-sku",price:{amount:"16.42"}}]});
    for(const id of [second!,third!]) expect((await read(id)).title.value).toBe("Shared Chelsea Boots");
    await expect(edit(second!,common)).rejects.toMatchObject({code:"shoe_draft_locked"});
    const before = (await getPlatformProduct(publishingDb,first!)).revisionId;
    await edit(template!.id,common);
    expect((await getPlatformProduct(publishingDb,first!)).revisionId).toBe(before);
    await edit(first!,{follow:["title"]});
    expect((await read(first!)).title.value).toBe("New Chelsea Boots");
    const {writePlatformProductRevision} = await import("../../../src/modules/publishing/platform-products.js");
    const generated=await getPlatformProduct(publishingDb,template!.id);
    await writePlatformProductRevision(publishingDb,template!.id,
      {...generated.content,description:{value:"Updated generated copy",source:"ai_suggestion"}},
      generated.version+1,now);
    expect((await read(first!)).description.value).toBe("Updated generated copy");
    expect((await read(second!)).description.value).not.toBe("Updated generated copy");
    const {syncGeneratedShoes}=await import("../../../src/modules/publishing/shoe-content.js");
    await publishingDb.execute("UPDATE platform_products SET shoe_parent_revision=NULL WHERE platform_product_id=$1",[first]);
    await syncGeneratedShoes(publishingDb,now);
    expect(await publishingDb.queryOne("SELECT 1 FROM platform_products WHERE platform_product_id=$1 AND shoe_parent_revision IS NULL",[first])).toBeUndefined();
    await selectionDb.execute("UPDATE product_selections SET publishing_result_json=NULL WHERE selection_id=$1",[selectionId]);

    // 4. Cloud job queue: POST /platform-drafts/batch-publish -> 202 + platform.jobs row
    const batchPubRes = await app.request("/api/publishing/platform-drafts/batch-publish", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "pub-batch-1",
      },
      body: JSON.stringify({
        draftIds: [claimedId],
        storeIds: [createdStore.storeId],
      }),
    });
    expect(batchPubRes.status).toBe(202);
    const batchPubBody = (await batchPubRes.json()) as {
      queued: boolean;
      jobId: string;
      status: string;
      requiredCapabilities: string[];
    };
    expect(batchPubBody).toMatchObject({
      queued: true,
      status: "queued",
      requiredCapabilities: ["ziniao"],
    });
    const jobs = await dbHandle.ctx.db
      .select()
      .from(platformJobs)
      .where(eq(platformJobs.id, batchPubBody.jobId));
    expect(jobs[0]).toMatchObject({
      id: batchPubBody.jobId,
      type: "publishing.batch.publish",
      capability: "ziniao",
    });

    // 5. Operations log & backup zip
    const opsRes = await app.request("/api/publishing/operations");
    expect(opsRes.status).toBe(200);
    const opsBody = (await opsRes.json()) as { items: Array<{ action: string }> };
    expect(opsBody.items.some((op) => op.action === "target_store_created")).toBe(true);
    expect(opsBody.items.some((op) => op.action === "platform_drafts_claimed")).toBe(true);
    expect(opsBody.items.some((op) => op.action === "platform_draft_revision_saved")).toBe(true);

    const backupRes = await app.request("/api/publishing/backups", { method: "POST" });
    expect(backupRes.status).toBe(200);
    expect(backupRes.headers.get("content-type")).toBe("application/zip");
    const zipBytes = new Uint8Array(await backupRes.arrayBuffer());
    expect(zipBytes.byteLength).toBeGreaterThan(20);

    // 6. Pad library draft endpoints work via both /pad-library?draft= and /platform-drafts/:draftId/pad
    const padDir = join(rootDir, "pad-library-files");
    await mkdir(join(padDir, "短靴"), { recursive: true });
    await writeFile(join(padDir, "短靴", "pad1.png"), png);
    await writeFile(join(padDir, "短靴", "pad2.png"), makePngBytes());

    const setPadPathRes = await app.request("/api/publishing/pad-library", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: padDir }),
    });
    expect(setPadPathRes.status).toBe(200);
    expect(await setPadPathRes.json()).toEqual({ path: padDir });

    const getDraftPadCompatRes = await app.request(
      `/api/publishing/pad-library?draft=${encodeURIComponent(claimedId)}`,
    );
    expect(getDraftPadCompatRes.status).toBe(200);
    const getDraftPadCompatBody = (await getDraftPadCompatRes.json()) as {
      category: string;
      name?: string;
      options: string[];
    };
    expect(getDraftPadCompatBody.category).toBe("短靴");
    expect(getDraftPadCompatBody.options).toEqual(expect.arrayContaining(["pad1.png", "pad2.png"]));
    expect(getDraftPadCompatBody.name).toBeTruthy();

    const postDraftPadCompatRes = await app.request(
      `/api/publishing/pad-library?draft=${encodeURIComponent(claimedId)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "random" }),
      },
    );
    expect(postDraftPadCompatRes.status).toBe(200);
    const postDraftPadCompatBody = (await postDraftPadCompatRes.json()) as {
      name?: string;
    };
    expect(["pad1.png", "pad2.png"]).toContain(postDraftPadCompatBody.name);

    const previewPadRes = await app.request(
      `/api/publishing/platform-drafts/${encodeURIComponent(claimedId)}/pad?preview=${encodeURIComponent(postDraftPadCompatBody.name!)}`,
    );
    expect(previewPadRes.status).toBe(200);
    expect(previewPadRes.headers.get("content-type")).toBe("image/png");

    // 7. createApiApp wires categoryAi from env VISION_API_KEY so fillWithAi does not fail with unconfigured error
    await saveTargetStoreRuleVersion(
      publishingDb,
      createdStore.storeId,
      "2001",
      {
        parserVersion: "shein-test-v1",
        categories: [{ id: "2001", label: "短靴" }],
        fields: [],
      },
      now,
    );

    const prevVisionKey = process.env.VISION_API_KEY;
    process.env.VISION_API_KEY = prevVisionKey?.trim() || "test-vision-key";
    try {
      const aiWiredApp = createApiApp({
        dbCtx: dbHandle.ctx,
        mediaDir,
        publishingDataDir,
        now: () => now,
      });
      const fillSchemaRes = await aiWiredApp.request(
        `/api/publishing/platform-drafts/${encodeURIComponent(claimedId)}/field-schema`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ categoryId: "2001", fillWithAi: true, localOnly: true }),
        },
      );
      expect(fillSchemaRes.status).toBe(200);
      const fillSchemaBody = (await fillSchemaRes.json()) as {
        aiFill?: { error?: string };
      };
      expect(fillSchemaBody.aiFill?.error).toBeUndefined();
    } finally {
      if (prevVisionKey === undefined) {
        delete process.env.VISION_API_KEY;
      } else {
        process.env.VISION_API_KEY = prevVisionKey;
      }
    }

    // Also verify publishingCategoryAi override fills required enum fields
    await saveTargetStoreRuleVersion(
      publishingDb,
      createdStore.storeId,
      "2002",
      {
        parserVersion: "shein-test-v1",
        categories: [{ id: "2002", label: "短靴" }],
        fields: [
          {
            id: "heel_height",
            label: "跟高",
            required: true,
            control: "select",
            options: ["opt-mid"],
            optionLabels: { "opt-mid": "中跟(3-5cm)" },
          },
        ],
      },
      now,
    );
    const mockAiApp = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
      publishingDataDir,
      now: () => now,
      publishingCategoryAi: {
        async rankCategories() {
          return [];
        },
        async chooseFieldValues() {
          return [{ fieldId: "heel_height", optionId: "opt-mid", confidence: 0.95, reason: "厚底短靴" }];
        },
      },
    });
    const mockFillRes = await mockAiApp.request(
      `/api/publishing/platform-drafts/${encodeURIComponent(claimedId)}/field-schema`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ categoryId: "2002", fillWithAi: true, localOnly: true }),
      },
    );
    expect(mockFillRes.status).toBe(200);
    const mockFillBody = (await mockFillRes.json()) as {
      aiFill?: { filledFieldIds?: string[]; error?: string };
    };
    expect(mockFillBody.aiFill?.error).toBeUndefined();
    expect(mockFillBody.aiFill?.filledFieldIds).toEqual(["heel_height"]);
  });
});

test("verified shoe selection keeps the approved quote for the smallest size", async () => {
  const { firstListingSkuTargets } = await import("../../../src/modules/publishing/first-listing-rules.js");
  const content = {
    variantAxes: [
      { axisCode: "color", values: [{ valueId: "black", sourceLabel: "黑色" }] },
      { axisCode: "size", values: [{ valueId: "36", platformValueId: "s36", platformValueLabel: "CN 36" }] },
    ],
    skus: [{ enabled: true, storeSku: "boot-36", selections: [
      { axisCode: "color", valueId: "black" }, { axisCode: "size", valueId: "36" },
    ] }],
  };
  expect(firstListingSkuTargets(content, 3534)[0]?.priceCents).toBe(1767);
  expect(firstListingSkuTargets(content, 3534, true)[0]?.priceCents).toBe(3534);
});
