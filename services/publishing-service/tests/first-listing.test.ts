import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import type { FirstListingObservation } from "@commerce/publishing-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createPng } from "../../../tests/support/media-fixtures.js";
import { publishingServiceDefinition } from "../src/definition.js";
import { dollarsToCents, firstListingMedia, firstListingSkuTargets } from "../src/first-listing-rules.js";
import {
  enrollFirstListing, firstListingWarehouse, resumeBlockedInitialStock, scheduleManualRecolorReviews,
  nextFirstListingStep, processScheduledFirstListings, scanFirstListingStore, setFirstListingEnabled,
  type FirstListingBrowser, type FirstListingPlan,
} from "../src/first-listing-workflow.js";
import { historyForAttempts } from "../src/publication-history.js";
import { getPublicationTask } from "../src/publication-tasks.js";
import { hasOrderedPadReceipts, listingReviewer, migratePublicationLifecycle, syncPublicationAttempt } from "../src/publication-lifecycle.js";
import { listPublicationHistory } from "../src/publication-history.js";
import { migratePublishingWorkflow } from "../src/publishing-migrations.js";
import { migratePublishingOperationLog } from "../src/publishing-operation-log.js";
import { migrateTargetStores, PublishingRequestError } from "../src/target-store.js";
import { readFirstListingQuote } from "../src/selection-service-client.js";
import type { StoreServiceClient } from "../src/store-service-client.js";
import {
  addPlatformStore, closePublicationFixtures, readyPlatformDrafts, recordingAdapter, request, resources, rules, startHarness,
} from "./support/publication-fixture.js";

afterEach(closePublicationFixtures);

const now = new Date("2026-12-13T06:00:00.000Z");
const plan: FirstListingPlan = {
  selectionId: "selected", forwarderId: "actual", planId: "current", quoteCents: 2500,
  padResourceIds: ["red-1", "red-2", "red-3"], skus: [{ storeSku: "red-35", color: "红色", size: 35, priceCents: 1250, inventory: 1 }],
};
const observation: FirstListingObservation = {
  spu: "original-spu", pendingListing: false, canRecolor: false, recolorVerified: false,
  pricesVerified: false, inventoryVerified: false, canList: false, listed: false,
};

describe("SHEIN 首次上架", () => {
  it("按美分比较整款核价，等于即拒绝，直接通过但过低时暂停", () => {
    expect(dollarsToCents("25.01")).toBe(2501);
    expect(dollarsToCents("25.001")).toBeUndefined();
    for (const quoteCents of [2499, 2500]) {
      expect(nextFirstListingStep("awaiting_quote", plan, { ...observation, quoteCents, quoteStatus: "actionable" }).action).toBe("reject_quote");
    }
    expect(nextFirstListingStep("awaiting_quote", plan, { ...observation, quoteCents: 2501, quoteStatus: "actionable" }).action).toBe("accept_quote");
    expect(nextFirstListingStep("awaiting_quote", plan, { ...observation, pendingListing: true, quoteCents: 2500 })).toMatchObject({
      stage: "awaiting_quote", reason: expect.any(String),
    });
    expect(nextFirstListingStep("awaiting_quote", plan, { ...observation, pendingListing: true }).action).toBeUndefined();
    expect(nextFirstListingStep("awaiting_quote", plan, { ...observation, pendingListing: true, quoteCents: 2501 }).stage).toBe("checking_recolor");
  });

  it("已有议价单作出相反决定时暂停，剩余议价单只能沿用同一个决定", () => {
    for (const [quoteCents, status, action] of [[2501, "accepted", "accept_quote"], [2500, "rejected", "reject_quote"]] as const) {
      const remaining = { ...observation, quoteCents, quoteStatus: "actionable" as const,
        quoteTickets: [{ id: "unresolved", status: "actionable" as const }] };
      expect(nextFirstListingStep("awaiting_quote", plan, {
        ...remaining, quoteTickets: [...remaining.quoteTickets, { id: "resolved", status }],
      }).action).toBe(action);
      expect(nextFirstListingStep("awaiting_quote", plan, {
        ...remaining, quoteTickets: [...remaining.quoteTickets,
          { id: "resolved", status: status === "accepted" ? "rejected" : "accepted" }],
      })).toEqual({ stage: "awaiting_quote", reason: "至少一张议价单已有相反的处理结果，请核对平台状态。" });
    }
  });

  it("只锁定与草稿绑定的入选商品实际货代当前方案", async () => {
    const row = { selectionId: "selection", decision: "selected", input: { category: "women_shoes" },
      forwarder: { forwarderId: "actual" }, publishing: { draftId: "draft", sourceProductId: "source", platform: "shein-us-marketplace" },
      pricingPlans: [
        { planId: "old", forwarderId: "actual", quoteUsd: 44, isCurrent: false },
        { planId: "other", forwarderId: "different", quoteUsd: 88, isCurrent: true },
        { planId: "locked", forwarderId: "actual", quoteUsd: 25.01, isCurrent: true },
      ] };
    const fetchMock = vi.fn().mockImplementation(async () => Response.json({ items: [row], page: { total: 1 } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const service = { baseUrl: "http://selection.test", token: "test" };
      expect(await readFirstListingQuote(service, "draft", "source")).toEqual({
        selectionId: "selection", forwarderId: "actual", planId: "locked", quoteCents: 2501,
      });
      expect(new URL(fetchMock.mock.calls[0]?.[0]).searchParams.get("publishingDraftId")).toBe("draft");
      await expect(readFirstListingQuote(service, "draft", "unrelated")).rejects.toThrow(/无法验证/);
    } finally { vi.unstubAllGlobals(); }
  });

  it("草稿和货号均无选品记录时不启用自动垫图", async () => {
    const lookup = vi.fn(async () => Response.json({ items: [], page: { total: 0 } }));
    vi.stubGlobal("fetch", lookup);
    try {
      const service = { baseUrl: "http://selection.test", token: "test" };
      expect(await readFirstListingQuote(service, "draft", "source", "123")).toBeUndefined();
      expect(lookup).toHaveBeenCalledTimes(2);
    } finally { vi.unstubAllGlobals(); }
  });

  it("未关联草稿按唯一且完全匹配的商品货号锁价，无需供应商链接", async () => {
    const service = { baseUrl: "http://selection.test", token: "test" };
    const item = { selectionId: "selection", decision: "selected", forwarder: { forwarderId: "actual" },
      input: { category: "women_shoes", productCode: "123" },
      pricingPlans: [{ planId: "plan", forwarderId: "actual", quoteUsd: 39.14, isCurrent: true }] };
    vi.stubGlobal("fetch", async (url: string) => Response.json(new URL(url).searchParams.has("publishingDraftId")
      ? { items: [], page: { total: 0 } } : { items: [item], page: { total: 1 } }));
    try {
      expect(await readFirstListingQuote(service, "draft", "source", "123")).toMatchObject({ quoteCents: 3914 });
      item.input.productCode = "1234";
      await expect(readFirstListingQuote(service, "draft", "source", "123")).rejects.toThrow(/无法验证/);
    } finally { vi.unstubAllGlobals(); }
  });

  it("重复同货号选品报价一致时可正常锁价，报价冲突时拒绝", async () => {
    const service = { baseUrl: "http://selection.test", token: "test" };
    const first = {
      selectionId: "sel-new", decision: "selected", forwarder: { forwarderId: "actual" },
      input: { category: "women_shoes", productCode: "1048706637424" },
      pricingPlans: [{ planId: "plan-new", forwarderId: "actual", quoteUsd: 28.75, isCurrent: true }],
    };
    const second = {
      selectionId: "sel-old", decision: "selected", forwarder: { forwarderId: "actual" },
      input: { category: "women_shoes", productCode: "1048706637424" },
      pricingPlans: [{ planId: "plan-old", forwarderId: "actual", quoteUsd: 28.75, isCurrent: true }],
    };
    const requestedUrls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requestedUrls.push(url);
      return Response.json(new URL(url).searchParams.has("publishingDraftId")
        ? { items: [], page: { total: 0 } }
        : { items: [first, second], page: { total: 2 } });
    });
    try {
      await expect(readFirstListingQuote(service, "draft", "source", "1048706637424")).resolves.toMatchObject({
        selectionId: "sel-new",
        quoteCents: 2875,
      });
      const fallbackUrl = new URL(requestedUrls[1]!);
      expect(fallbackUrl.searchParams.get("exactProductCode")).toBe("1048706637424");
      expect(fallbackUrl.searchParams.get("decision")).toBe("selected");

      second.pricingPlans[0]!.quoteUsd = 31.2;
      await expect(readFirstListingQuote(service, "draft", "source", "1048706637424")).rejects.toThrow(/无法验证/);
    } finally { vi.unstubAllGlobals(); }
  });

  it("自动上架按回读顺序改价、补库存，平台已上架时不重复操作", () => {
    const view = { ...observation, automaticShelf: true, pendingListing: true, recolorVerified: true };
    expect(nextFirstListingStep("pricing", plan, view).action).toBe("price");
    expect(nextFirstListingStep("stock", plan, view).action).toBeUndefined();
    const priced = { ...view, pricesVerified: true };
    expect(nextFirstListingStep("stock", plan, priced).action).toBe("stock");
    const ready = { ...priced, inventoryVerified: true, canList: true };
    expect(nextFirstListingStep("ready_to_list", plan, ready).action).toBe("list");
    expect(nextFirstListingStep("ready_to_list", plan, { ...ready, listed: true })).toEqual({ stage: "listed" });
  });

  it("复色需要明确入口，改价和库存都验证后才允许手动上架", () => {
    const view = { ...observation, pendingListing: true, canList: true };
    expect(nextFirstListingStep("checking_recolor", plan, { ...view, canRecolor: true })).toEqual({ stage: "awaiting_recolor" });
    expect(nextFirstListingStep("awaiting_recolor", plan, { ...view, recolorBlockedReason: "存在审核中的 SKC" }))
      .toEqual({ stage: "checking_recolor", reason: "存在审核中的 SKC" });
    expect(nextFirstListingStep("awaiting_recolor", plan, { ...view, canRecolor: true }).action).toBe("recolor");
    expect(nextFirstListingStep("ready_to_list", plan, { ...view, recolorVerified: true, pricesVerified: true }, true).action).toBeUndefined();
    const ready = { ...view, recolorVerified: true, pricesVerified: true, inventoryVerified: true };
    expect(nextFirstListingStep("ready_to_list", plan, ready).action).toBeUndefined();
    expect(nextFirstListingStep("ready_to_list", plan, ready, true).action).toBe("list");
  });

  it("跨颜色使用同一个最小常规码，保留 32 和 48 的报价及零库存", () => {
    const variants = [["red", 32], ["red", 35], ["white", 35], ["brown", 36], ["white", 48]] as const;
    const variantAxes = [{ axisCode: "color", values: ["red", "white", "brown"].map((color) => ({
      valueId: color, platformValueLabel: color,
    })) }, { axisCode: "size", values: [32, 35, 36, 48].map((value) => ({
      valueId: String(value), platformValueId: `platform-${value}`, platformValueLabel: `CN${value}`,
    })) }];
    const skus = variants.map(([color, size]) => ({ enabled: true, storeSku: `${color}-${size}`,
      selections: [{ axisCode: "color", valueId: color }, { axisCode: "size", valueId: String(size) }] }));
    expect(firstListingSkuTargets({ variantAxes, skus }, 2500)).toEqual([
      { storeSku: "red-32", color: "red", size: 32, priceCents: 2500, inventory: 0 },
      { storeSku: "red-35", color: "red", size: 35, priceCents: 1250, inventory: 1 },
      { storeSku: "white-35", color: "white", size: 35, priceCents: 1250, inventory: 1 },
      { storeSku: "brown-36", color: "brown", size: 36, priceCents: 2500, inventory: 100 },
      { storeSku: "white-48", color: "white", size: 48, priceCents: 2500, inventory: 0 },
    ]);
    expect(firstListingSkuTargets({ variantAxes, skus }, 2501)).toEqual([
      { storeSku: "red-32", color: "red", size: 32, priceCents: 2501, inventory: 0 },
      { storeSku: "red-35", color: "red", size: 35, priceCents: 1251, inventory: 1 },
      { storeSku: "white-35", color: "white", size: 35, priceCents: 1251, inventory: 1 },
      { storeSku: "brown-36", color: "brown", size: 36, priceCents: 2501, inventory: 100 },
      { storeSku: "white-48", color: "white", size: 48, priceCents: 2501, inventory: 0 },
    ]);
    expect(() => firstListingSkuTargets({ variantAxes, skus: [skus[0]!, skus[4]!] }, 2500)).toThrow(/常规码/);
  });

  it("拒绝两个店铺 SKU 映射到相同的平台颜色和尺码", () => {
    const variantAxes = [
      { axisCode: "color", values: [{ valueId: "red-a", platformValueLabel: "红色" }, { valueId: "red-b", platformValueLabel: "红" }] },
      { axisCode: "size", values: [{ valueId: "35", platformValueId: "platform-35", platformValueLabel: "CN35" }] },
    ];
    const skus = ["red-a", "red-b"].map((valueId) => ({ enabled: true, storeSku: `${valueId}-35`,
      selections: [{ axisCode: "color", valueId }, { axisCode: "size", valueId: "35" }] }));
    expect(() => firstListingSkuTargets({ variantAxes, skus }, 2500)).toThrow(/颜色和中国单码/);
  });

  it("实际图库中垫图排在第9至11位或顺序错误时拦截提交", () => {
    const firstListingPads = plan.padResourceIds.map(resourceId => ({ resourceId, color: "红色", platformImageId: "/" + resourceId }));
    const pads = firstListingPads.map(pad => pad.platformImageId);
    const verify = (platformImageIds: string[]) => hasOrderedPadReceipts(plan.padResourceIds, {
      state: "verified", verified: true, firstListingPads, firstListingGalleries: [{ color: "红色", platformImageIds }],
    });
    expect(verify([...Array.from({ length: 8 }, (_, i) => "/detail" + i), ...pads])).toBe(false);
    expect(verify([...pads].reverse())).toBe(false);
    expect(verify([...pads, "/detail"])).toBe(true);
  });

  it("用显式资源 ID 置顶指定垫图，保持其他图片相对顺序", () => {
    const images = ["red-2", "regular-1", "red-3", "regular-2", "red-1"].map((id) => ({
      assetRef: `/images/${id}`, sourceResourceId: id, sourceRole: "detail", colorValueId: "red",
    }));
    const results = firstListingMedia(images, plan.padResourceIds);
    expect(results.initial.map(({ sourceResourceId }) => sourceResourceId)).toEqual([...plan.padResourceIds, "regular-1", "regular-2"]);
    expect(results.final.map(({ sourceResourceId }) => sourceResourceId)).toEqual(["regular-1", "regular-2"]);
    expect(() => firstListingMedia(images, ["red-1", "red-2", "missing"])).toThrow(/垫图/);
  });

  it("重复对已注入垫图的店铺快照调用 prepareLibraryMedia 时幂等去重", async () => {
    const { prepareLibraryMedia } = await import("../src/platform-draft-publication.js");
    const pad = { assetRef: "/tmp/pad.png", width: 1000, height: 1000 };
    const snapshot = {
      variantAxes: [{ axisCode: "color", platformAttributeId: "27", values: [{ valueId: "c1" }] }],
      skus: [{ enabled: true, selections: [{ axisCode: "color", valueId: "c1" }] }],
      media: [
        { assetRef: "/tmp/old-pad.png", width: 1000, height: 1000, colorValueId: "c1", sourceRole: "detail", sourceResourceId: "library:0:0" },
        { assetRef: "/tmp/real-1.jpg", width: 1000, height: 1000, colorValueId: "c1", sourceRole: "detail", sourceResourceId: "real-1", restoreAfterPads: true },
        { assetRef: "/tmp/real-2.jpg", width: 1000, height: 1000, colorValueId: "c1", sourceRole: "sku", sourceResourceId: "real-2" },
      ],
    };
    const first = prepareLibraryMedia(snapshot, pad, 11);
    const second = prepareLibraryMedia({ ...snapshot, media: first.media }, pad, 11);
    expect(second.ids).toEqual(["library:0:0", "library:0:1", "library:0:2"]);
    expect(second.media).toHaveLength(5);
    expect(() => firstListingMedia(second.media, second.ids)).not.toThrow();
  });

  it.each([
    { automatic: false, linked: true },
    { automatic: true, linked: true },
    { automatic: true, linked: false },
    { automatic: false, linked: false },
  ])("首次上架锁价并生成零库存快照，普通店铺沿用原图，使用图库 $automatic，已关联草稿 $linked", async ({ automatic, linked }) => {
    let selectedDraftId = "";
    let quoteUsd = 25.01;
    let quoteLookups = 0;
    const selection = createServer((req, response) => {
      const url = new URL(req.url!, "http://selection.test");
      quoteLookups += 1;
      const selected = selectedDraftId && (linked
        ? url.searchParams.get("publishingDraftId") === selectedDraftId
        : url.searchParams.get("productCode") === "SHOE-42");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ items: selected ? [{
        selectionId: "selection", decision: "selected",
        input: { category: "women_shoes", productCode: "SHOE-42" },
        forwarder: { forwarderId: "forwarder" },
        publishing: linked ? { draftId: selectedDraftId, sourceProductId: "first-listing-product", platform: "shein-us-marketplace" } : {},
        pricingPlans: [{ planId: "plan", forwarderId: "forwarder", quoteUsd, isCurrent: true }],
      }] : [], page: { total: selected ? 1 : 0 } }));
    });
    const selectionUrl = await listen(selection);
    resources.push({ close: () => close(selection) });
    const adapter = recordingAdapter();
    adapter.readRules = async () => ({
      ...rules(),
      variantAxes: [
        { id: "27", label: "颜色", role: "main", options: [{ id: "red", label: "红色" }] },
        { id: "size", label: "尺寸", role: "other", options: [32, 35, 36, 48].map((size) =>
          ({ id: `cn-${size}`, label: `CN${size}`, groupLabel: "中国码单码" })) },
      ],
    });
    const observeFirstListing = vi.fn(async () => observation);
    const verifyFirstListingWarehouse = vi.fn(async () => true);
    const harness = await startHarness(adapter, {
      selectionService: { baseUrl: selectionUrl, token: "test" },
      httpStoreService: {
        observeFirstListing, applyFirstListing: vi.fn(),
        createStore: vi.fn(async (_body, _key, storeId) => ({ storeId, idempotent: false })),
        deleteStore: vi.fn(), setConnectionStatus: vi.fn(),
        startConnectionRecovery: vi.fn<StoreServiceClient["startConnectionRecovery"]>(async (storeId) => ({ recoveryId: "connected", storeId,
          status: "connected", detailCode: null, attempts: 1, lastCheckedAt: now.toISOString(), nextCheckAt: null,
          createdAt: now.toISOString(), updatedAt: now.toISOString(), endedAt: now.toISOString() })),
        readConnectionRecovery: vi.fn(async () => ({ connectionStatus: "connected", recovery: null })), verifyFirstListingWarehouse,
      },
    });
    const post = (path: string, body: unknown, key?: string, method = "POST") => request(harness.baseUrl, path, {
      method, body: JSON.stringify(body), headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
    });
    const shop = await addPlatformStore(harness.baseUrl, "first-listing", "shein-us-marketplace");
    const ordinaryShop = await addPlatformStore(harness.baseUrl, "regular-publishing", "shein-us-marketplace");
    expect((await post(`/v1/stores/${shop}/first-listing`, { enabled: true }, undefined, "PUT")).status).toBe(200);
    if (automatic) {
      const folder = join(harness.dataDir, "图库");
      await mkdir(join(folder, "通用"), { recursive: true });
      await writeFile(join(folder, "通用", "pad.png"), createPng(1200, 1200));
      expect((await post("/v1/pad-library", { path: folder })).status).toBe(200);
    }
    const [draft] = await readyPlatformDrafts(harness.baseUrl, "shein-us-marketplace", ["first-listing-product"], "first-listing");
    selectedDraftId = draft!.platformProductId;
    const path = `/v1/platform-drafts/${selectedDraftId}`;
    const padIds: string[] = automatic ? ["library:0:0", "library:0:1", "library:0:2"] : [];
    if (automatic) {
      expect(await (await request(harness.baseUrl, path + "/pad")).json()).toMatchObject({ name: "pad.png" });
      await rm(join(harness.dataDir, "图库"), { recursive: true });
    }
    for (const width of automatic ? [] : [1200, 1300, 1400]) {
      const upload = await request(harness.baseUrl, `${path}/media?colorValueId=red`, {
        method: "POST", headers: { "content-type": "image/png" }, body: createPng(width, 1200),
      });
      expect(upload.status).toBe(201);
      padIds.unshift((await upload.json() as { media: { sourceResourceId: string } }).media.sourceResourceId);
    }
    const revision = await post(`${path}/revisions`, {
      productCode: { value: "SHOE-42", source: "manual" },
      ...(automatic ? {} : { firstListingPadResourceIds: padIds }),
      skus: [32, 35, 36, 48].map((size) => ({ sourceSkuId: `first-listing-${size}`, inventory: 17 })),
    });
    expect(revision.status).toBe(201);
    const revisionId = (await revision.json() as { revisionId: string }).revisionId;
    const storeIds = [shop, ordinaryShop];
    verifyFirstListingWarehouse.mockResolvedValueOnce(false);
    const unavailableWarehouse = await post(`${path}/preflight`, { storeIds });
    expect(await unavailableWarehouse.json()).toMatchObject({ items: [
      { storeId: shop, ok: false, code: "first_listing_warehouse_missing" }, { storeId: ordinaryShop, ok: true },
    ] });
    const preflight = await post(`${path}/preflight`, { storeIds });
    const preflightResult = await preflight.json();
    expect(preflightResult, JSON.stringify(preflightResult)).toMatchObject({ items: [{ storeId: shop, ok: true }, { storeId: ordinaryShop, ok: true }] });
    const rulesDb = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: harness.dataDir });
    try {
      await rulesDb.execute("DELETE FROM platform_rule_versions WHERE store_id = $1", [shop]);
    } finally {
      await rulesDb.close();
    }
    quoteLookups = 0;
    const body = { storeIds, revisionId, confirmed: true, preflightIfNeeded: true };
    const published = await post(`${path}/publish`, body, "first-listing-confirm");
    expect(published.status).toBe(202);
    const result = await published.json();
    expect(result).toMatchObject({ items: [{ storeId: shop, ok: true }, { storeId: ordinaryShop, ok: true }] });
    quoteUsd = 99;
    const replay = await post(`${path}/publish`, body, "first-listing-confirm");
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(result);
    expect(verifyFirstListingWarehouse.mock.calls).toEqual([[shop], [shop], [shop]]);
    expect(quoteLookups).toBe(linked ? 1 : 2);
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: harness.dataDir });
    try {
      const snapshots = await database.query<{ storeId: string; contentJson: string; planJson: string | null; version: number }>(`
        SELECT a.store_id AS "storeId", d.content_json AS "contentJson", f.plan_json AS "planJson", d.version
        FROM publication_attempts a JOIN draft_revisions d ON d.revision_id = a.revision_id
        LEFT JOIN first_listing_runs f ON f.attempt_id = a.attempt_id
      `);
      expect(snapshots).toHaveLength(2);
      const configured = snapshots.find(({ storeId }) => storeId === shop)!;
      expect(configured.version).toBe(3);
      const content = JSON.parse(configured.contentJson);
      expect(content.defaults.warehouse).toBe("零界限-美东JFK");
      expect(content.media.map((image: { sourceResourceId: string }) => image.sourceResourceId)).toEqual([...padIds, "image-1"]);
      expect(content.skus).toEqual(Array.from({ length: 4 }, () => expect.objectContaining({ inventory: 0, price: expect.objectContaining({ amount: "19.99" }) })));
      const lockedPlan = JSON.parse(configured.planJson!) as FirstListingPlan;
      expect(lockedPlan).toMatchObject({
        selectionId: "selection", planId: "plan", quoteCents: 2501,
        skus: [
          { color: "红色", size: 32, priceCents: 2501, inventory: 0 }, { color: "红色", size: 35, priceCents: 1251, inventory: 1 },
          { color: "红色", size: 36, priceCents: 2501, inventory: 100 }, { color: "红色", size: 48, priceCents: 2501, inventory: 0 },
        ],
      });
      expect(lockedPlan.skus.map(({ storeSku }) => storeSku))
        .toEqual(content.skus.map(({ storeSku }: { storeSku: string }) => storeSku));
      const ordinary = snapshots.find(({ storeId }) => storeId === ordinaryShop)!;
      expect(ordinary.planJson).toBeNull();
      const ordinaryContent = JSON.parse(ordinary.contentJson);
      expect(ordinaryContent.media[0].sourceResourceId).toBe("image-1");
      expect(ordinaryContent.skus.every((sku: { inventory: number }) => sku.inventory === 17)).toBe(true);

      const attemptId = (result as { items: Array<{ attemptId: string }> }).items[0]!.attemptId;
      await database.execute("UPDATE publication_attempts SET current_step = 'media_upload' WHERE attempt_id = $1", [attemptId]);
      await database.execute(`INSERT INTO publication_step_evidence (attempt_id, step, status, evidence_json, completed_at)
        VALUES ($1, 'media_upload', 'progressed', '{}', $2)`, [attemptId, now.toISOString()]);
      const task = await request(harness.baseUrl, `/v1/publication-tasks/${attemptId}`);
      expect(await task.json()).toMatchObject({ steps: expect.arrayContaining([
        { step: "media_upload", status: "current", completedAt: null },
      ]) });
      const attempt = await request(harness.baseUrl, `/v1/publication-attempts/${attemptId}`);
      expect(await attempt.json()).toMatchObject({ steps: [] });

      const productImage = content.media.at(-1).sourceAssetRef;
      expect(productImage).toBeTruthy();
      expect((await historyForAttempts(database, [attemptId]))[0]?.imageResourceRef).toBe(productImage);

      // 旧快照只在首次上架计划中保留了垫图 ID。
      delete content.firstListingPadResourceIds;
      await database.execute(`UPDATE draft_revisions SET content_json = $1 WHERE revision_id =
        (SELECT revision_id FROM publication_attempts WHERE attempt_id = $2)`, [JSON.stringify(content), attemptId]);
      expect((await historyForAttempts(database, [attemptId]))[0]?.imageResourceRef).toBe(productImage);
      if (!automatic) content.media.reverse();
      await database.execute(`UPDATE draft_revisions SET content_json = $1 WHERE revision_id =
        (SELECT revision_id FROM publication_attempts WHERE attempt_id = $2)`, [JSON.stringify(content), attemptId]);
      await harness.worker.runUntilIdle();
      const sent = vi.mocked(adapter.fillAndVerify).mock.calls.find(([input]) => input.attemptId === attemptId);
      expect(sent?.[0].content).toMatchObject({ firstListingPadResourceIds: padIds });
      await database.execute(`UPDATE publication_attempts SET status = 'published', submitted_at = $1 WHERE attempt_id = $2`,
        [now.toISOString(), attemptId]);
      const recheck = await post(`/v1/publication-attempts/${attemptId}/first-listing/recheck`, {});
      expect(recheck.status).toBe(202);
      expect(await recheck.json()).toEqual({ checked: 1 });
      expect(observeFirstListing).toHaveBeenCalledTimes(1);
      expect(await getPublicationTask(database, attemptId)).toMatchObject({
        listingSchedule: { manualRequired: true, nextCheckAt: null },
      });
    } finally { await database.close(); }
  });

  async function prepareShop(database: Awaited<ReturnType<typeof openAsyncServiceDatabase>>) {
    await migrateTargetStores(database);
    await migratePublishingWorkflow(database);
    await migratePublicationLifecycle(database);
    await migratePublishingOperationLog(database);
    await database.exec(`
      INSERT INTO target_stores (store_id, name, platform, platform_store_id, connection_status, created_at)
        VALUES ('shop', 'shop', 'shein-us-marketplace', 'platform-shop', 'connected', '${now.toISOString()}');
      INSERT INTO platform_rule_versions (rule_version_id, store_id, category_id, parser_version, content_hash, rules_json, fetched_at)
        VALUES ('rule', 'shop', 'shoes', 'fixture', 'hash', '{}', '${now.toISOString()}');
      INSERT INTO placement_tasks (task_id, source_product_id, store_id, status, created_at)
        VALUES ('task', 'source', 'shop', 'drafting', '${now.toISOString()}');
      INSERT INTO publishing_drafts (draft_id, task_id, status, current_revision_id, created_at)
        VALUES ('draft', 'task', 'ready', 'revision', '${now.toISOString()}');
      INSERT INTO draft_revisions (revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at)
        VALUES ('revision', 'draft', 1, 'rule', 'hash', '{}', '${now.toISOString()}');
      INSERT INTO publication_attempts (attempt_id, draft_id, revision_id, store_id, idempotency_key, request_hash,
        submission_mode, status, product_code, submitted_at, created_at)
        VALUES ('attempt', 'draft', 'revision', 'shop', 'key', 'hash', 'manual', 'platform_processing', 'product',
          '${now.toISOString()}', '${now.toISOString()}');
    `);
    await setFirstListingEnabled(database, "shop", true, now);
  }

  it("旧版待复色任务先补查审核，保留报价、原图库、待确认操作及终态", async () => {
    const directory = await mkdtemp(join(tmpdir(), "listing-upgrade-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await enrollFirstListing(database, "attempt", "shop", plan);
      await saveMedia(database);
      const evidence = () => database.queryOne("SELECT evidence_json FROM publication_step_evidence WHERE step = 'media_upload'");
      const original = await evidence();
      const snapshot = () => database.queryOne("SELECT * FROM first_listing_runs WHERE attempt_id = 'attempt'");
      await database.execute("UPDATE first_listing_runs SET stage = 'awaiting_recolor', quote_cents = 8811, checked_at = $1", [now.toISOString()]);
      await migratePublicationLifecycle(database);
      expect(await snapshot()).toMatchObject({ stage: "awaiting_review", quote_cents: 8811, plan_json: JSON.stringify(plan) });
      await database.exec("UPDATE first_listing_runs SET stage = 'awaiting_quote', stage_entered_at = NULL, pending_action = 'accept_quote', pending_quote_ticket = 'original'");
      await migratePublicationLifecycle(database);
      expect(await snapshot()).toMatchObject({ stage: "awaiting_quote", pending_action: "accept_quote", pending_quote_ticket: "original" });
      for (const stage of ["listed", "rejected"]) {
        await database.execute("UPDATE first_listing_runs SET stage = $1, stage_entered_at = NULL", [stage]);
        const prior = await snapshot();
        await migratePublicationLifecycle(database);
        expect(await snapshot()).toEqual(prior);
      }
      expect(await evidence()).toEqual(original);
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("只复核指定商品，逐张确认议价，等待审核时定时重查，超过24小时提醒并继续", async () => {
    const directory = await mkdtemp(join(tmpdir(), "listing-schedule-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await database.exec(`
        UPDATE draft_revisions SET content_json = '{"title":{"value":"shoe"},"skus":[]}';
        INSERT INTO draft_revisions (revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at)
          VALUES ('other-revision', 'draft', 2, 'rule', 'hash2', '{}', '${now.toISOString()}');
        INSERT INTO publication_attempts (attempt_id, draft_id, revision_id, store_id, idempotency_key, request_hash,
          submission_mode, status, product_code, submitted_at, created_at)
          VALUES ('other', 'draft', 'other-revision', 'shop', 'other', 'hash', 'manual', 'platform_processing', 'other',
            '${now.toISOString()}', '${now.toISOString()}');
      `);
      for (const id of ["attempt", "other"]) await enrollFirstListing(database, id, "shop", plan);
      const other = () => database.queryOne("SELECT * FROM first_listing_runs WHERE attempt_id = 'other'");
      const before = await other();
      const adapter = recordingAdapter();
      const review = vi.fn(async () => ({ state: "platform_processing" as const, platformProductId: observation.spu }));
      adapter.syncStatus = review;
      const submitted: string[] = ["one"];
      const read = vi.fn<FirstListingBrowser["observeFirstListing"]>(async () => ({
        ...observation, quoteCents: 8811, quoteStatus: submitted.length === 3 ? "accepted" : "actionable",
        quoteTickets: ["one", "two", "three"].map(id => ({ id, status: submitted.includes(id) ? "accepted" as const : "actionable" as const })),
      }));
      const browser: FirstListingBrowser = {
        observeFirstListing: read,
        review: listingReviewer(database, directory, { "shein-us-marketplace": adapter, "aliexpress-global": adapter }),
        applyFirstListing: async (_, target, action) => {
          if (action === "accept_quote") submitted.push(target.quoteTicketId!);
          return "submitted";
        },
      };
      const recheck = () => scanFirstListingStore(database, browser, "shop", now, { recheckAttemptId: "attempt" });
      await recheck();
      expect(submitted).toEqual(["one", "two", "three"]);
      expect(review).toHaveBeenCalledOnce();
      expect(await other()).toEqual(before);
      expect(await getPublicationTask(database, "attempt")).toMatchObject({
        listingStage: "awaiting_review", listingSchedule: { nextCheckAt: new Date(now.getTime() + 900000).toISOString() },
      });
      await database.exec("UPDATE first_listing_runs SET stage = 'listed' WHERE attempt_id = 'other'");
      const later = new Date(now.getTime() + 86400000);
      expect(await processScheduledFirstListings(database, browser, later)).toBe(true);
      expect(await getPublicationTask(database, "attempt")).toMatchObject({
        listingSchedule: { timedOut: true, nextCheckAt: new Date(later.getTime() + 900000).toISOString() },
      });
      await setFirstListingEnabled(database, "shop", false, later);
      expect(await processScheduledFirstListings(database, browser, new Date(later.getTime() + 900000))).toBe(false);
      expect(review).toHaveBeenCalledTimes(2);
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  async function saveMedia(database: Awaited<ReturnType<typeof openAsyncServiceDatabase>>) {
    await database.execute(`INSERT INTO publication_step_evidence (attempt_id, step, status, evidence_json, completed_at)
      VALUES ('attempt', 'media_upload', 'completed', $1, $2)`, [JSON.stringify({
      firstListingPads: plan.padResourceIds.map(resourceId => ({ resourceId, color: "红色", platformImageId: "/" + resourceId })),
      firstListingGalleries: [{ color: "红色", platformImageIds: ["/red-1", "/red-2", "/red-3", "/detail"] }],
    }), now.toISOString()]);
  }

  it.each(["skc_info can not empty", "timeout", "submitted", "stale", "rejected"])("改价回执 %s 只恢复明确失败的旧请求", async (result) => {
    const directory = await mkdtemp(join(tmpdir(), "listing-cost-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await enrollFirstListing(database, "attempt", "shop", plan);
      await saveMedia(database);
      await database.exec("UPDATE publication_attempts SET status = 'published', binding_external_store_id = 'openapi', binding_target_id = 'openapi:test'");
      await database.execute("UPDATE first_listing_runs SET stage = 'pricing', pending_action = $1, stage_entered_at = $2",
        [result === "rejected" ? null : "price", now.toISOString()]);
      await database.execute(`INSERT INTO publishing_operations(operation_id, action, target_type, target_id, result, details_json, occurred_at)
        VALUES ('log', $1, 'publication_attempt', 'attempt', 'pending', $2, $3)`,
        [result === "submitted" ? "first_listing_price" : "first_listing_checked",
          JSON.stringify({ stage: "pricing", reason: result === "stale" ? "skc_info can not empty" : result }),
          new Date(now.getTime() + (result === "stale" ? -1000 : 1000)).toISOString()]);
      const apply = vi.fn<FirstListingBrowser["applyFirstListing"]>(async () => {
        if (result === "rejected") throw new PublishingRequestError("first_listing_price_rejected", "SHEIN 拒绝改价", 409);
        return "submitted";
      });
      const browser = { applyFirstListing: apply, observeFirstListing: async () => ({ ...observation, automaticShelf: true, recolorVerified: true }) };
      for (const minutes of [15, 30]) await processScheduledFirstListings(database, browser, new Date(now.getTime() + minutes * 60000));
      expect(apply.mock.calls.map(call => call[2])).toEqual(["skc_info can not empty", "rejected"].includes(result) ? ["price"] : []);
      expect(await database.queryOne("SELECT pending_action, manual_required FROM first_listing_runs")).toEqual(
        result === "rejected" ? { pending_action: null, manual_required: 1 } : { pending_action: "price", manual_required: 0 });
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["空库存", "非零", "重复", "待确认", "已提交", "暂停"])("旧库存任务仅自动接续未写入的整款空库存 · %s", async scenario => {
    const directory = await mkdtemp(join(tmpdir(), "listing-resume-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await enrollFirstListing(database, "attempt", "shop", plan);
      await saveMedia(database);
      await database.exec("UPDATE publication_attempts SET status = 'published', binding_external_store_id = 'openapi', binding_target_id = 'openapi:test'");
      await database.execute("UPDATE draft_revisions SET content_json = $1", [JSON.stringify({
        defaults: { warehouse: firstListingWarehouse }, skus: [{ storeSku: "red-35", enabled: true, inventory: scenario === "非零" ? 1 : 0 }],
      })]);
      await database.execute("UPDATE first_listing_runs SET stage = 'stock', manual_required = 1, pending_action = $1, reason = $2",
        [scenario === "待确认" ? "stock" : null, scenario === "重复" ? "库存记录重复" : "零界限-美东JFK 整款未返回库存记录（1 个 SKU），无法确认实际库存。"]);
      if (scenario === "暂停") await setFirstListingEnabled(database, "shop", false, now);
      await database.execute(`INSERT INTO publishing_operations(operation_id, action, target_type, target_id, result, details_json, occurred_at)
        VALUES ('log', $1, 'publication_attempt', 'attempt', 'succeeded', '{}', $2)`,
        [scenario === "已提交" ? "first_listing_stock" : "first_listing_price_confirmed", now.toISOString()]);
      await resumeBlockedInitialStock(database, now);
      await resumeBlockedInitialStock(database, now);
      const writes: string[] = [];
      const view = { ...observation, pendingListing: true, automaticShelf: true, pricesVerified: true, recolorVerified: true };
      await processScheduledFirstListings(database, {
        observeFirstListing: async () => view,
        applyFirstListing: async (_, target, action) => {
          writes.push(action);
          if (action === "stock" && target.stockMode === "initialize") view.inventoryVerified = view.canList = true;
          if (action === "list") view.listed = true;
          return "submitted";
        },
      }, now);
      expect(writes).toEqual(scenario === "空库存" ? ["stock", "list"] : []);
      expect(await database.queryOne("SELECT stage, manual_required FROM first_listing_runs")).toEqual(
        scenario === "空库存" ? { stage: "listed", manual_required: 0 } : { stage: "stock", manual_required: 1 });
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["验签失败", "已提交", "超时"])("旧库存操作%s 时仅允许明确拒绝的请求在自动复核后重试", async result => {
    const directory = await mkdtemp(join(tmpdir(), "listing-signature-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await enrollFirstListing(database, "attempt", "shop", plan);
      await saveMedia(database);
      await database.exec("UPDATE publication_attempts SET status = 'published', binding_external_store_id = 'openapi', binding_target_id = 'openapi:test'");
      await database.execute("UPDATE first_listing_runs SET stage = 'stock', pending_action = 'stock', stage_entered_at = $1", [now.toISOString()]);
      await database.execute(`INSERT INTO publishing_operations(operation_id, action, target_type, target_id, result, details_json, occurred_at)
        VALUES ('stock-log', $1, 'publication_attempt', 'attempt', 'pending', $2, $3)`,
        [result === "已提交" ? "first_listing_stock" : "first_listing_checked",
          JSON.stringify({ stage: "stock", reason: result === "超时" ? "超时" : "签名错误:请求头参数异常，未通过验签策略，请检查" }), now.toISOString()]);
      const apply = vi.fn<FirstListingBrowser["applyFirstListing"]>(async () => "submitted");
      const browser = { applyFirstListing: apply, observeFirstListing: async () => ({
        ...observation, automaticShelf: true, pendingListing: true, pricesVerified: true, recolorVerified: true,
      }) };
      for (const minutes of [15, 30]) await processScheduledFirstListings(database, browser,
        new Date(now.getTime() + minutes * 60000));
      expect(apply.mock.calls.map(call => call[2])).toEqual(result === "验签失败" ? ["stock"] : []);
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([0, 1])("原库存 %i 时仅零库存允许初始化，写入超时后重复点击只回读，确认后立即上架", async inventory => {
    const directory = await mkdtemp(join(tmpdir(), "listing-timeout-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await enrollFirstListing(database, "attempt", "shop", plan);
      await database.exec("UPDATE publication_attempts SET status = 'published', binding_external_store_id = 'openapi', binding_target_id = 'openapi:test'; UPDATE first_listing_runs SET stage = 'stock'");
      await database.execute("UPDATE draft_revisions SET content_json = $1", [JSON.stringify({
        defaults: { warehouse: firstListingWarehouse }, skus: [{ storeSku: "red-35", enabled: true, inventory }],
      })]);
      await saveMedia(database);
      const view = { ...observation, automaticShelf: true, pendingListing: true, pricesVerified: true, recolorVerified: true };
      const writes: string[] = [];
      const modes: unknown[] = [];
      const browser: FirstListingBrowser = {
        observeFirstListing: async (_, target) => { modes.push(target.stockMode); return view; },
        applyFirstListing: async (_, __, action) => {
          writes.push(action);
          if (action === "stock") throw new Error("timeout");
          view.listed = true;
          return "submitted";
        },
      };
      const recheck = () => scanFirstListingStore(database, browser, "shop", now, { recheckAttemptId: "attempt" });
      await recheck();
      await recheck();
      expect(writes).toEqual(["stock"]);
      expect(modes).toEqual([inventory === 0 ? "initialize" : undefined, "confirm"]);
      expect(await getPublicationTask(database, "attempt")).toMatchObject({ listingPendingAction: "stock" });
      view.inventoryVerified = true;
      view.canList = true;
      await recheck();
      expect(writes).toEqual(["stock", "list"]);
      expect(await getPublicationTask(database, "attempt")).toMatchObject({ listingStage: "listed", listingSchedule: { nextCheckAt: null } });
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("list 阶段抛出 shein_openapi_rejected 时清理 pending_action 并转人工复核且记录失败日志", async () => {
    const directory = await mkdtemp(join(tmpdir(), "listing-list-reject-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await enrollFirstListing(database, "attempt", "shop", plan);
      await saveMedia(database);
      await database.exec("UPDATE publication_attempts SET status = 'published', binding_external_store_id = 'openapi', binding_target_id = 'openapi:test'");
      await database.execute("UPDATE first_listing_runs SET stage = 'ready_to_list'");
      const view = {
        ...observation,
        automaticShelf: true,
        pendingListing: true,
        recolorVerified: true,
        pricesVerified: true,
        inventoryVerified: true,
        canList: true,
      };
      const browser: FirstListingBrowser = {
        observeFirstListing: async () => view,
        applyFirstListing: async () => {
          throw new PublishingRequestError("shein_openapi_rejected", "售价未维护，无法上架", 409);
        },
      };
      await processScheduledFirstListings(database, browser, now);
      expect(await database.queryOne("SELECT pending_action, manual_required, reason FROM first_listing_runs")).toEqual({
        pending_action: null,
        manual_required: 1,
        reason: "售价未维护，无法上架",
      });
      expect(await database.queryOne("SELECT action, result FROM publishing_operations WHERE action = 'first_listing_list'")).toEqual({
        action: "first_listing_list",
        result: "failed",
      });
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("store_service_unavailable 时清理 pending_action 并保持自动重试，store_service_timeout 时保留且仅回读", async () => {
    for (const code of ["store_service_unavailable", "store_service_timeout"] as const) {
      const directory = await mkdtemp(join(tmpdir(), `listing-${code}-`));
      const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
      try {
        await prepareShop(database);
        await enrollFirstListing(database, "attempt", "shop", plan);
        await saveMedia(database);
        await database.exec("UPDATE publication_attempts SET status = 'published', binding_external_store_id = 'openapi', binding_target_id = 'openapi:test'");
        await database.execute("UPDATE first_listing_runs SET stage = 'pricing'");
        const view = { ...observation, automaticShelf: true, recolorVerified: true };
        let shouldFail = true;
        const apply = vi.fn<FirstListingBrowser["applyFirstListing"]>(async () => {
          if (shouldFail) {
            shouldFail = false;
            throw new PublishingRequestError(code, code, 409);
          }
          view.pricesVerified = true;
          return "submitted";
        });
        const browser: FirstListingBrowser = {
          observeFirstListing: async () => view,
          applyFirstListing: apply,
        };
        await processScheduledFirstListings(database, browser, now);
        expect(await database.queryOne("SELECT pending_action, manual_required FROM first_listing_runs")).toEqual({
          pending_action: code === "store_service_unavailable" ? null : "price",
          manual_required: 0,
        });
        const later = new Date(now.getTime() + 30 * 60_000);
        await processScheduledFirstListings(database, browser, later);
        expect(apply.mock.calls.map((call) => call[2])).toEqual(
          code === "store_service_unavailable" ? ["price", "price", "stock"] : ["price"],
        );
      } finally {
        await database.close();
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  it("无提交日志且超过2小时时仅非 stock/recolor_review 自动重置并重试", async () => {
    for (const scenario of [
      { stage: "pricing", pendingAction: "price", expectRetry: true },
      { stage: "recolor_review", pendingAction: "recolor", expectRetry: false },
      { stage: "stock", pendingAction: "stock", expectRetry: false },
    ] as const) {
      const directory = await mkdtemp(join(tmpdir(), `listing-stale-${scenario.stage}-`));
      const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
      try {
        await prepareShop(database);
        await enrollFirstListing(database, "attempt", "shop", plan);
        await saveMedia(database);
        await database.exec("UPDATE publication_attempts SET status = 'published', binding_external_store_id = 'openapi', binding_target_id = 'openapi:test'");
        await database.execute(
          "UPDATE first_listing_runs SET stage = $1, pending_action = $2, stage_entered_at = $3",
          [scenario.stage, scenario.pendingAction, now.toISOString()],
        );
        const view = {
          ...observation,
          automaticShelf: true,
          pendingListing: true,
          recolorVerified: scenario.stage !== "recolor_review",
          pricesVerified: scenario.stage === "stock",
        };
        const apply = vi.fn<FirstListingBrowser["applyFirstListing"]>(async () => "submitted");
        const browser: FirstListingBrowser = {
          observeFirstListing: async () => view,
          applyFirstListing: apply,
        };
        const afterTwoHours = new Date(now.getTime() + 2 * 60 * 60_000);
        await processScheduledFirstListings(database, browser, afterTwoHours);
        expect(apply).toHaveBeenCalledTimes(scenario.expectRetry ? 1 : 0);
        if (scenario.expectRetry) {
          expect(await database.queryOne("SELECT action, result FROM publishing_operations WHERE action = 'first_listing_price' ORDER BY occurred_at ASC LIMIT 1")).toEqual({
            action: "first_listing_price",
            result: "failed",
          });
        }
      } finally {
        await database.close();
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  it.each([9900, 8811])("无议价单审核通过，核定价 %i，仅明确达标才检查复色", async (quoteCents) => {
    const directory = await mkdtemp(join(tmpdir(), "listing-review-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await enrollFirstListing(database, "attempt", "shop", plan);
      await saveMedia(database);
      const order: string[] = [];
      const browser: FirstListingBrowser = {
        review: async () => {
          order.push("review");
          await database.exec("UPDATE publication_attempts SET status = 'published'");
        },
        observeFirstListing: async (_, target) => {
          order.push(target.requiresQuote ? "quote" : "permission");
          return { ...observation, quoteStatus: "accepted", quoteCents };
        },
        applyFirstListing: vi.fn(),
      };
      await processScheduledFirstListings(database, browser, now);
      expect(order).toEqual(quoteCents === 9900 ? ["quote", "review"] : ["quote", "review", "permission"]);
      expect(await getPublicationTask(database, "attempt")).toMatchObject({
        listingStage: quoteCents === 9900 ? "awaiting_quote" : "checking_recolor",
        listingSchedule: { manualRequired: quoteCents === 9900 },
      });
      expect(browser.applyFirstListing).not.toHaveBeenCalled();
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["浏览器", "API", "API 低价"])("%s 每15分钟复查，只处理登记的新提交，且结果未知时重启后只读核实", async (channel) => {
    const directory = await mkdtemp(join(tmpdir(), "first-listing-"));
    const databaseUrl = process.env.FIRST_LISTING_TEST_DATABASE_URL;
    const open = () => openAsyncServiceDatabase(publishingServiceDefinition, {
      dataDir: directory, ...(databaseUrl ? { databaseUrl } : {}),
    });
    let database = await open();
    const read = vi.fn<FirstListingBrowser["observeFirstListing"]>().mockResolvedValue({
      ...observation, quoteCents: 2600, quoteStatus: "actionable", quoteTickets: [{ id: "ticket", status: "actionable" }],
    });
    const apply = vi.fn<FirstListingBrowser["applyFirstListing"]>().mockResolvedValue("unknown");
    const browser = { observeFirstListing: read, applyFirstListing: apply };
    try {
      await prepareShop(database);
      expect(await processScheduledFirstListings(database, browser, now)).toBe(false);
      expect(read).not.toHaveBeenCalled();
      if (channel !== "浏览器") {
        await database.exec(`UPDATE publication_attempts SET binding_external_store_id = 'openapi', binding_target_id = 'openapi:test',
          platform_product_id = 'original-spu' WHERE attempt_id = 'attempt'`);
      }
      await enrollFirstListing(database, "attempt", "shop", plan);
      await database.exec(`
        ALTER TABLE first_listing_runs DROP COLUMN can_list;
        ALTER TABLE first_listing_runs DROP COLUMN pending_quote_ticket;
      `);
      await migratePublicationLifecycle(database);
      expect((await listPublicationHistory(database)).items).toMatchObject([{
        historyId: "attempt",
        firstListing: { stage: "awaiting_quote", planQuoteCents: 2500, canList: false },
      }]);
      await expect(scanFirstListingStore(database, browser, "shop", now, { listAttemptId: "attempt" })).rejects.toThrow(/才能上架/);
      if (channel !== "浏览器") {
        read.mockResolvedValueOnce({ ...observation, quoteStatus: "accepted", quoteCents: 9900, pendingListing: true });
        await scanFirstListingStore(database, browser, "shop", now);
        expect(apply).not.toHaveBeenCalled();
        expect(await database.queryOne("SELECT stage, quote_cents FROM first_listing_runs"))
          .toMatchObject({ stage: "awaiting_quote", quote_cents: null });
        await database.exec(`UPDATE draft_revisions SET content_json = '{"title":{"value":"shoe"},"skus":[]}'`);
        const adapter = recordingAdapter();
        const review = vi.fn(async () => ({ state: "platform_processing" as const, platformProductId: "original-spu" }));
        adapter.syncStatus = review;
        const adapters = { "shein-us-marketplace": adapter, "aliexpress-global": adapter };
        const noTicket = vi.fn<FirstListingBrowser["observeFirstListing"]>().mockResolvedValue(null);
        await syncPublicationAttempt(database, directory, adapters, "attempt", now, noTicket);
        expect(noTicket.mock.invocationCallOrder[0]).toBeLessThan(review.mock.invocationCallOrder[0]!);
        review.mockClear();
        if (channel === "API 低价") {
          read.mockResolvedValue({ ...observation, quoteCents: 1860, quoteStatus: "actionable",
            quoteTickets: [{ id: "ticket", status: "actionable" }] });
        }
        await syncPublicationAttempt(database, directory, adapters, "attempt", now, read);
        expect(review).not.toHaveBeenCalled();
        if (channel === "API 低价") {
          expect(apply).not.toHaveBeenCalled();
          apply.mockImplementationOnce(async () => {
            read.mockResolvedValue({ ...observation, quoteStatus: "rejected", quoteTickets: [{ id: "ticket", status: "rejected" }] });
            return "submitted";
          });
          expect(await processScheduledFirstListings(database, browser, now)).toBe(true);
          expect(apply).toHaveBeenCalledWith("shop", expect.objectContaining({ quoteTicketId: "ticket" }), "reject_quote", 1860);
          expect(await getPublicationTask(database, "attempt")).toMatchObject({
            status: "rejected",
            listingStage: "rejected",
          });
          expect(await database.queryOne("SELECT status FROM publication_observations WHERE attempt_id = 'attempt' AND status = 'rejected'"))
            .toMatchObject({ status: "rejected" });
          expect(await processScheduledFirstListings(database, browser, now)).toBe(false);
          expect(apply).toHaveBeenCalledTimes(1);

          // 验证迁移能够收口历史上已拒绝但主记录卡在 platform_processing 的任务。
          await database.exec("UPDATE publication_attempts SET status = 'platform_processing', next_status_sync_at = '2026-12-14T16:20:16.792Z' WHERE attempt_id = 'attempt'");
          await migratePublicationLifecycle(database);
          expect(await database.queryOne("SELECT status, next_status_sync_at FROM publication_attempts WHERE attempt_id = 'attempt'"))
            .toEqual({ status: "rejected", next_status_sync_at: null });
          return;
        }
        expect(await getPublicationTask(database, "attempt")).toMatchObject({
          status: "platform_processing", listingStage: "awaiting_quote", listingQuoteCents: 2600,
          events: expect.arrayContaining([expect.objectContaining({ action: "first_listing_quote_received", quoteUsd: "26.00" })]),
        });
        expect(apply).not.toHaveBeenCalled();
        read.mockResolvedValueOnce({ ...observation, quoteCents: 2600, quoteStatus: "actionable",
          quoteTickets: [{ id: "ticket", status: "actionable" }] })
          .mockResolvedValueOnce({ ...observation, quoteStatus: "accepted", quoteCents: 9900 });
        expect(await processScheduledFirstListings(database, browser, now)).toBe(true);
      } else {
        await scanFirstListingStore(database, browser, "shop", now);
      }
      expect(apply).toHaveBeenCalledTimes(1);
      expect(apply.mock.calls[0]?.slice(2)).toEqual(["accept_quote", 2600]);
      await database.close();
      database = await open();
      // 待核价阶段前 2 分钟采用 30s 阶梯退避：29s 未到期，30s 触发复查。
      expect(await processScheduledFirstListings(database, browser, new Date(now.getTime() + 29_000))).toBe(false);
      await processScheduledFirstListings(database, browser, new Date(now.getTime() + 30_000));
      expect(apply).toHaveBeenCalledTimes(1);
      read.mockResolvedValue({
        ...observation, quoteCents: 2600, quoteStatus: "rejected", pendingListing: true,
        quoteTickets: [{ id: "ticket", status: "rejected" }],
      });
      await scanFirstListingStore(database, browser, "shop", now);
      expect(await database.queryOne("SELECT stage, pending_action FROM first_listing_runs WHERE attempt_id = 'attempt'"))
        .toMatchObject({ stage: "awaiting_quote", pending_action: "accept_quote" });
      expect(apply).toHaveBeenCalledTimes(1);
      expect(await getPublicationTask(database, "attempt")).toMatchObject({ listingPendingAction: "accept_quote" });
      read.mockResolvedValue({ ...observation, quoteCents: 2600, quoteStatus: "accepted", pendingListing: true,
        quoteTickets: [{ id: "ticket", status: "accepted" }] });
      await scanFirstListingStore(database, browser, "shop", now);
      if (channel === "浏览器") {
        await database.exec("UPDATE publication_attempts SET status = 'published' WHERE attempt_id = 'attempt'");
        await scanFirstListingStore(database, { ...browser, review: async () => {} }, "shop", now);
      }
      if (channel === "API") {
        expect(await getPublicationTask(database, "attempt")).toMatchObject({ listingStage: "awaiting_review" });
        expect((await listPublicationHistory(database)).items[0]?.firstListing?.stage).toBe("awaiting_review");
        expect(await scanFirstListingStore(database, browser, "shop", now)).toEqual({ checked: 0 });
        const approved = recordingAdapter();
        approved.syncStatus = async () => ({ state: "published", platformProductId: "original-spu" });
        await syncPublicationAttempt(database, directory, {
          "shein-us-marketplace": approved, "aliexpress-global": approved,
        }, "attempt", now, read);
      }
      expect(await database.queryOne("SELECT stage, pending_action FROM first_listing_runs WHERE attempt_id = 'attempt'"))
        .toMatchObject({ stage: "checking_recolor", pending_action: null });

      const galleries = [{ color: "红色", platformImageIds: ["/pad-1", "/pad-2", "/pad-3", "/ordinary"] }];
      const pads = plan.padResourceIds.map((resourceId, index) => ({ resourceId, color: "红色", platformImageId: `/pad-${index + 1}` }));
      await database.execute(`INSERT INTO publication_step_evidence (attempt_id, step, status, evidence_json, completed_at)
        VALUES ('attempt', 'media_upload', 'completed', $1, $2)`, [JSON.stringify({ firstListingPads: pads, firstListingGalleries: galleries }), now.toISOString()]);
      const automaticShelf = channel === "API";
      let view = { ...observation, pendingListing: true, canRecolor: true, automaticShelf };
      read.mockImplementation(async () => view);
      apply.mockImplementation(async (_store, target, action) => {
        expect(target.spu).toBe("original-spu");
        expect(target.warehouse).toBe("零界限-美东JFK");
        switch (action) {
          case "recolor":
            expect(target.pads).toEqual(pads);
            view = { ...view, canRecolor: false, recolorVerified: true };
            break;
          case "price":
            if (automaticShelf) view = { ...view, pricesVerified: true };
            break;
          case "hold_listing": view = { ...view, manualShelf: true, canHoldListing: false }; break;
          case "stock":
            expect(target.skus).toEqual(plan.skus);
            view = { ...view, inventoryVerified: true, canList: !automaticShelf, listed: automaticShelf, pendingListing: !automaticShelf };
            break;
          case "list": view = { ...view, canList: false, listed: true, recolorVerified: false }; return "unknown";
        }
        return "submitted";
      });
      if (automaticShelf) {
        read.mockResolvedValueOnce({ ...view, canRecolor: false, recolorBlockedReason: "平台暂不允许编辑" });
        expect(await processScheduledFirstListings(database, browser, now)).toBe(true);
        expect(await getPublicationTask(database, "attempt")).toMatchObject({
          listingStage: "checking_recolor", listingReason: "平台暂不允许编辑",
        });
        expect(await processScheduledFirstListings(database, browser, new Date(now.getTime() + 14 * 60_000))).toBe(false);
        expect(apply).toHaveBeenCalledTimes(1);
        const single = { recheckAttemptId: "attempt" };
        const recheck = () => scanFirstListingStore(database, browser, "shop", now, single);
        const scheduled = await database.queryOne("SELECT next_scan_at FROM first_listing_stores");
        read.mockResolvedValueOnce({ ...view, canRecolor: false, recolorBlockedReason: "编辑权限已变化" });
        await recheck();
        expect(await database.queryOne("SELECT next_scan_at FROM first_listing_stores")).toEqual(scheduled);
        expect(apply).toHaveBeenCalledTimes(1);
        await recheck();
        expect(apply.mock.calls.map((call) => call[2])).toEqual(["accept_quote", "recolor"]);
        expect(await database.queryOne("SELECT stage, pending_action, next_check_at FROM first_listing_runs WHERE attempt_id = 'attempt'"))
          .toMatchObject({ stage: "recolor_review", pending_action: "recolor", next_check_at: expect.any(String) });
        await recheck();
        await expect(recheck()).rejects.toThrow(/已结束/);
        expect(await processScheduledFirstListings(database, browser, now)).toBe(false);
        expect(apply.mock.calls.map((call) => call[2])).toEqual(["accept_quote", "recolor", "price", "stock"]);
        expect(await database.queryOne("SELECT stage, can_list, pending_action FROM first_listing_runs WHERE attempt_id = 'attempt'"))
          .toMatchObject({ stage: "listed", can_list: 0, pending_action: null });
        return;
      }
      for (let index = 0; index < 2; index += 1) await scanFirstListingStore(database, browser, "shop", now);
      expect(await getPublicationTask(database, "attempt")).toMatchObject({ listingStage: "pricing", listingPendingAction: "price" });
      expect(apply.mock.calls.map((call) => call[2])).toEqual(["accept_quote", "recolor", "price"]);
      view = { ...view, pricesVerified: true, canHoldListing: true };
      await scanFirstListingStore(database, browser, "shop", now);
      expect(apply.mock.calls.map((call) => call[2])).toEqual(["accept_quote", "recolor", "price", "hold_listing", "stock"]);
      expect(await database.queryOne("SELECT stage, can_list FROM first_listing_runs WHERE attempt_id = 'attempt'"))
        .toMatchObject({ stage: "ready_to_list", can_list: 1 });
      await scanFirstListingStore(database, browser, "shop", now, { listAttemptId: "attempt" });
      expect(await database.queryOne("SELECT stage, can_list, pending_action FROM first_listing_runs WHERE attempt_id = 'attempt'"))
        .toMatchObject({ stage: "ready_to_list", can_list: 0, pending_action: "list" });
      await expect(scanFirstListingStore(database, browser, "shop", now, { listAttemptId: "attempt" })).rejects.toThrow(/操作结果待核实/);
      view = { ...view, recolorVerified: true };
      await scanFirstListingStore(database, browser, "shop", now);
      expect(await database.queryOne("SELECT stage, can_list, pending_action FROM first_listing_runs WHERE attempt_id = 'attempt'"))
        .toMatchObject({ stage: "listed", can_list: 0, pending_action: null });
      expect(await database.queryOne(`
        SELECT result FROM publishing_operations WHERE action = 'first_listing_stock_confirmed'
      `)).toMatchObject({ result: "succeeded" });
      expect(await database.query(`
        SELECT action, result FROM publishing_operations WHERE action LIKE 'first_listing_list%' ORDER BY action
      `)).toEqual([
        { action: "first_listing_list", result: "pending" },
        { action: "first_listing_list_confirmed", result: "succeeded" },
      ]);
      expect(apply.mock.calls.filter(([, , action]) => action === "list")).toHaveLength(1);
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("无垫图首次上架在核价通过并审核通过后跳过复色直接自动改价、写库存并上架", async () => {
    const directory = await mkdtemp(join(tmpdir(), "first-listing-nopad-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await database.exec(`UPDATE draft_revisions SET content_json = '{"title":{"value":"shoe"},"skus":[]}';
        UPDATE publication_attempts SET binding_external_store_id = 'openapi', binding_target_id = 'openapi:test',
        platform_product_id = 'nopad-spu' WHERE attempt_id = 'attempt'`);
      const noPadPlan: FirstListingPlan = { ...plan, padResourceIds: [] };
      await enrollFirstListing(database, "attempt", "shop", noPadPlan);

      let view: FirstListingObservation = {
        ...observation,
        spu: "nopad-spu",
        quoteCents: 2600,
        quoteStatus: "actionable",
        quoteTickets: [{ id: "ticket-1", status: "actionable" }],
        recolorVerified: true,
        automaticShelf: true,
      };
      const read = vi.fn<FirstListingBrowser["observeFirstListing"]>(async () => view);
      const apply = vi.fn<FirstListingBrowser["applyFirstListing"]>(async (_store, target, action) => {
        expect(target.pads).toEqual([]);
        expect(target.galleries).toEqual([]);
        if (action === "accept_quote") {
          view = { ...view, quoteStatus: "accepted", quoteTickets: [{ id: "ticket-1", status: "accepted" }] };
        } else if (action === "price") {
          view = { ...view, pricesVerified: true };
        } else if (action === "stock") {
          view = { ...view, inventoryVerified: true, listed: true };
        }
        return "submitted";
      });
      const adapter = recordingAdapter();
      adapter.syncStatus = async () => ({ state: "published", platformProductId: "nopad-spu" });
      const browser: FirstListingBrowser = {
        observeFirstListing: read,
        applyFirstListing: apply,
        review: listingReviewer(database, directory, { "shein-us-marketplace": adapter, "aliexpress-global": adapter }),
      };

      expect(await processScheduledFirstListings(database, browser, now)).toBe(true);
      expect(apply.mock.calls.map(([, , action]) => action)).toEqual(["accept_quote", "price", "stock"]);
      expect(await database.queryOne("SELECT stage, pending_action FROM first_listing_runs WHERE attempt_id = 'attempt'"))
        .toEqual({ stage: "listed", pending_action: null });
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("后台任务占用店铺租约时仍允许首次上架预检与加入发布队列", async () => {
    let selectedDraftId = "";
    const selection = createServer((req, response) => {
      const url = new URL(req.url!, "http://selection.test");
      const selected = selectedDraftId && url.searchParams.get("publishingDraftId") === selectedDraftId;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        items: selected ? [{
          selectionId: "selection-busy", decision: "selected",
          input: { category: "women_shoes", productCode: "SHOE-BUSY" },
          forwarder: { forwarderId: "forwarder" },
          publishing: { draftId: selectedDraftId, sourceProductId: "first-listing-product", platform: "shein-us-marketplace" },
          pricingPlans: [{ planId: "plan", forwarderId: "forwarder", quoteUsd: 26, isCurrent: true }],
        }] : [],
        page: { total: selected ? 1 : 0 },
      }));
    });
    resources.push({ close: () => close(selection) });
    const selectionUrl = await listen(selection);
    const adapter = recordingAdapter();
    adapter.readRules = async () => ({
      ...rules(),
      variantAxes: [
        { id: "27", label: "颜色", role: "main", options: [{ id: "red", label: "红色" }] },
        { id: "size", label: "尺寸", role: "other", options: [32, 35, 36, 48].map((size) =>
          ({ id: `cn-${size}`, label: `CN${size}`, groupLabel: "中国码单码" })) },
      ],
    });
    const harness = await startHarness(adapter, {
      selectionService: { baseUrl: selectionUrl, token: "test" },
      httpStoreService: {
        observeFirstListing: vi.fn(async () => observation),
        applyFirstListing: vi.fn(),
        createStore: vi.fn(async (_body, _key, storeId) => ({ storeId, idempotent: false })),
        deleteStore: vi.fn(),
        setConnectionStatus: vi.fn(),
        startConnectionRecovery: vi.fn<StoreServiceClient["startConnectionRecovery"]>(async (storeId) => ({
          recoveryId: "connected", storeId, status: "connected", detailCode: null,
          attempts: 1, lastCheckedAt: now.toISOString(), nextCheckAt: null,
          createdAt: now.toISOString(), updatedAt: now.toISOString(), endedAt: now.toISOString(),
        })),
        readConnectionRecovery: vi.fn(async () => ({ connectionStatus: "connected", recovery: null })),
        verifyFirstListingWarehouse: vi.fn(async () => true),
      },
    });
    const post = (path: string, body: unknown, key?: string, method = "POST") => request(harness.baseUrl, path, {
      method, body: JSON.stringify(body), headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
    });
    const shop = await addPlatformStore(harness.baseUrl, "busy-shop", "shein-us-marketplace");
    expect((await post(`/v1/stores/${shop}/first-listing`, { enabled: true }, undefined, "PUT")).status).toBe(200);
    const folder = join(harness.dataDir, "图库");
    await mkdir(join(folder, "通用"), { recursive: true });
    await writeFile(join(folder, "通用", "pad.png"), createPng(1200, 1200));
    expect((await post("/v1/pad-library", { path: folder })).status).toBe(200);

    const [draft] = await readyPlatformDrafts(harness.baseUrl, "shein-us-marketplace", ["first-listing-product"], "busy-test");
    selectedDraftId = draft!.platformProductId;
    const rev = await post(`/v1/platform-drafts/${selectedDraftId}/revisions`, {
      productCode: { value: "SHOE-BUSY", source: "manual" },
      skus: [32, 35, 36, 48].map((size) => ({ sourceSkuId: `first-listing-${size}`, inventory: 17 })),
    });
    const revisionId = (await rev.json() as { revisionId: string }).revisionId;
    await post(`/v1/platform-drafts/${selectedDraftId}/preflight`, { storeIds: [shop] });

    // 模拟后台 worker 正占用该店铺的浏览器/首架巡检租约。
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: harness.dataDir });
    try {
      await database.execute(
        `UPDATE target_stores SET lease_owner = 'worker-scan', lease_expires_at = $1 WHERE store_id = $2`,
        [new Date(Date.now() + 5 * 60_000).toISOString(), shop],
      );
      const preflightWhileBusy = await post(`/v1/platform-drafts/${selectedDraftId}/preflight`, { storeIds: [shop] });
      expect(preflightWhileBusy.status).toBe(200);
      expect(await preflightWhileBusy.json()).toMatchObject({ items: [{ storeId: shop, ok: true }] });

      const publishWhileBusy = await post(`/v1/platform-drafts/${selectedDraftId}/publish`, {
        storeIds: [shop], revisionId, confirmed: true,
      }, "busy-publish-confirm");
      expect(publishWhileBusy.status).toBe(202);
      expect(await publishWhileBusy.json()).toMatchObject({ items: [{ storeId: shop, ok: true, attemptId: expect.any(String) }] });
    } finally {
      await database.close();
    }
  });

  it("OpenAPI 店铺首次预检与并发首架扫描/状态同步同时进行时不阻塞且复用类目规则", async () => {
    let selectedDraftId = "";
    const selection = createServer((req, response) => {
      const url = new URL(req.url!, "http://selection.test");
      const selected = selectedDraftId && url.searchParams.get("publishingDraftId") === selectedDraftId;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        items: selected ? [{
          selectionId: "selection-concurrent-openapi", decision: "selected",
          input: { category: "women_shoes", productCode: "SHOE-CONCURRENT" },
          forwarder: { forwarderId: "forwarder" },
          publishing: { draftId: selectedDraftId, sourceProductId: "first-listing-product", platform: "shein-us-marketplace" },
          pricingPlans: [{ planId: "plan", forwarderId: "forwarder", quoteUsd: 26, isCurrent: true }],
        }] : [],
        page: { total: selected ? 1 : 0 },
      }));
    });
    resources.push({ close: () => close(selection) });
    const selectionUrl = await listen(selection);
    const adapter = recordingAdapter();
    const readRulesSpy = vi.fn(async () => ({
      ...rules(),
      parserVersion: "shein-openapi-rules-1",
      variantAxes: [
        { id: "27", label: "颜色", role: "main" as const, options: [{ id: "red", label: "红色" }] },
        {
          id: "size",
          label: "尺寸",
          role: "other" as const,
          options: [32, 35, 36, 48].map((size) => ({ id: `cn-${size}`, label: `CN${size}`, groupLabel: "中国码单码" })),
        },
      ],
    }));
    adapter.readRules = readRulesSpy;

    let releaseScanObserve!: () => void;
    const scanBlocked = new Promise<void>((resolve) => { releaseScanObserve = resolve; });
    const observeFirstListing = vi.fn(async () => {
      await scanBlocked;
      return observation;
    });
    const harness = await startHarness(adapter, {
      selectionService: { baseUrl: selectionUrl, token: "test" },
      httpStoreService: {
        observeFirstListing,
        applyFirstListing: vi.fn(),
        createStore: vi.fn(async (_body, _key, storeId) => ({ storeId, idempotent: false })),
        deleteStore: vi.fn(),
        setConnectionStatus: vi.fn(),
        startConnectionRecovery: vi.fn<StoreServiceClient["startConnectionRecovery"]>(async (storeId) => ({
          recoveryId: "connected", storeId, status: "connected", detailCode: null,
          attempts: 1, lastCheckedAt: now.toISOString(), nextCheckAt: null,
          createdAt: now.toISOString(), updatedAt: now.toISOString(), endedAt: now.toISOString(),
        })),
        readConnectionRecovery: vi.fn(async () => ({
          connectionStatus: "connected", openApiReady: true, recovery: null,
        })),
        verifyFirstListingWarehouse: vi.fn(async () => true),
      },
    });
    const post = (path: string, body: unknown, key?: string, method = "POST") => request(harness.baseUrl, path, {
      method, body: JSON.stringify(body), headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
    });
    const shopA = await addPlatformStore(harness.baseUrl, "openapi-shop-a", "shein-us-marketplace");
    const shopB = await addPlatformStore(harness.baseUrl, "openapi-shop-b", "shein-us-marketplace");
    expect((await post(`/v1/stores/${shopA}/first-listing`, { enabled: true }, undefined, "PUT")).status).toBe(200);
    expect((await post(`/v1/stores/${shopB}/first-listing`, { enabled: true }, undefined, "PUT")).status).toBe(200);
    const folder = join(harness.dataDir, "图库");
    await mkdir(join(folder, "通用"), { recursive: true });
    await writeFile(join(folder, "通用", "pad.png"), createPng(1200, 1200));
    expect((await post("/v1/pad-library", { path: folder })).status).toBe(200);

    const [draft] = await readyPlatformDrafts(harness.baseUrl, "shein-us-marketplace", ["first-listing-product"], "concurrent-test");
    selectedDraftId = draft!.platformProductId;
    const rev = await post(`/v1/platform-drafts/${selectedDraftId}/revisions`, {
      productCode: { value: "SHOE-CONCURRENT", source: "manual" },
      skus: [32, 35, 36, 48].map((size) => ({ sourceSkuId: `first-listing-${size}`, inventory: 17 })),
    });
    const revisionId = (await rev.json() as { revisionId: string }).revisionId;

    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: harness.dataDir });
    try {
      // 模拟 shopA 正处于首架扫描（持有 scan_lease_owner），shopB 残留或正被占用浏览器 lease_owner，
      // 且此时两家店均未缓存过该类目的规则。
      await database.execute(
        `UPDATE target_stores SET lease_owner = 'worker-sync', lease_expires_at = $1 WHERE store_id = $2`,
        [new Date(Date.now() + 5 * 60_000).toISOString(), shopB],
      );
      await database.execute(
        `INSERT INTO first_listing_stores (store_id, enabled, next_scan_at, scan_lease_owner, scan_lease_expires_at)
         VALUES ($1, 1, $2, 'bg-worker-scan', $3)
         ON CONFLICT (store_id) DO UPDATE SET scan_lease_owner = excluded.scan_lease_owner, scan_lease_expires_at = excluded.scan_lease_expires_at`,
        [shopA, now.toISOString(), new Date(Date.now() + 5 * 60_000).toISOString()],
      );
      // 同一店铺的并发首架扫描仍受 scan_lease_owner 互斥保护。
      await expect(scanFirstListingStore(database, {
        observeFirstListing,
        applyFirstListing: vi.fn(),
      }, shopA, now)).rejects.toMatchObject({ code: "store_profile_busy" });
    } finally {
      await database.close();
    }
    releaseScanObserve();

    // 首次 preflight（尚无任何规则缓存）：两家店同时预检应全部成功，不会报 store_profile_busy；
    // 且 shopA 读取到的 shein-openapi 规则会直接复用到 shopB，只需拉取 1 次平台规则。
    const preflightRes = await post(`/v1/platform-drafts/${selectedDraftId}/preflight`, { storeIds: [shopA, shopB] });
    expect(preflightRes.status).toBe(200);
    expect(await preflightRes.json()).toMatchObject({
      items: [
        { storeId: shopA, ok: true },
        { storeId: shopB, ok: true },
      ],
    });
    expect(readRulesSpy).toHaveBeenCalledTimes(1);

    const publishRes = await post(`/v1/platform-drafts/${selectedDraftId}/publish`, {
      storeIds: [shopA, shopB], revisionId, confirmed: true,
    }, "concurrent-openapi-publish");
    expect(publishRes.status).toBe(202);
    expect(await publishRes.json()).toMatchObject({
      items: [
        { storeId: shopA, ok: true, attemptId: expect.any(String) },
        { storeId: shopB, ok: true, attemptId: expect.any(String) },
      ],
    });
  });

  it("遇到 IP 白名单拦截时触发同店熔断并延后 60 分钟重试", async () => {
    const directory = await mkdtemp(join(tmpdir(), "listing-ip-circuit-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await database.exec(`
        INSERT INTO draft_revisions (revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at)
          VALUES ('other-revision', 'draft', 2, 'rule', 'hash2', '{}', '${now.toISOString()}');
        INSERT INTO publication_attempts (attempt_id, draft_id, revision_id, store_id, idempotency_key, request_hash,
          submission_mode, status, product_code, submitted_at, created_at)
          VALUES ('other', 'draft', 'other-revision', 'shop', 'other', 'hash', 'manual', 'platform_processing', 'other',
            '${now.toISOString()}', '${now.toISOString()}');
      `);
      await enrollFirstListing(database, "attempt", "shop", plan);
      await enrollFirstListing(database, "other", "shop", plan);
      await database.exec(`
        UPDATE publication_attempts SET binding_external_store_id = 'openapi', binding_target_id = 'openapi:spu-1'
        WHERE attempt_id IN ('attempt', 'other');
        UPDATE first_listing_runs SET spu = CASE WHEN attempt_id = 'attempt' THEN 'SPU-1' ELSE 'SPU-2' END;
      `);

      const observeFirstListing = vi.fn<FirstListingBrowser["observeFirstListing"]>(async () => {
        throw new PublishingRequestError("shein_openapi_rejected", "IP is not in the whitelist: 14.19.38.34", 409);
      });
      await scanFirstListingStore(database, {
        observeFirstListing,
        applyFirstListing: vi.fn(),
      }, "shop", now, { scheduled: true });

      expect(observeFirstListing).toHaveBeenCalledTimes(1);
      const firstRun = await database.queryOne<{
        failures: number;
        manual_required: number;
        next_check_at: string | null;
        reason: string | null;
      }>("SELECT failures, manual_required, next_check_at, reason FROM first_listing_runs WHERE attempt_id = 'attempt'");
      expect(firstRun).toEqual({
        failures: 1,
        manual_required: 0,
        next_check_at: new Date(now.getTime() + 60 * 60_000).toISOString(),
        reason: "IP is not in the whitelist: 14.19.38.34",
      });
      const secondRun = await database.queryOne<{ failures: number }>(
        "SELECT failures FROM first_listing_runs WHERE attempt_id = 'other'",
      );
      expect(secondRun?.failures).toBe(0);
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("提交复色后不立即回读，复色驳回转人工后保留每60分钟定时查验并在审核通过后自动继续", async () => {
    const directory = await mkdtemp(join(tmpdir(), "listing-recolor-retry-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await enrollFirstListing(database, "attempt", "shop", plan);
      await saveMedia(database);
      await database.exec("UPDATE publication_attempts SET status = 'published', binding_external_store_id = 'openapi', binding_target_id = 'openapi:test'");
      await database.execute("UPDATE first_listing_runs SET stage = 'awaiting_recolor', spu = 'original-spu'");

      let recolorVerified = false;
      let rejected = false;
      const observeFirstListing = vi.fn<FirstListingBrowser["observeFirstListing"]>(async () => ({
        ...observation,
        pendingListing: true,
        automaticShelf: true,
        canRecolor: !rejected && !recolorVerified,
        recolorVerified,
        ...(rejected ? { conflict: "复色审核驳回。" } : {}),
      }));
      const applyFirstListing = vi.fn<FirstListingBrowser["applyFirstListing"]>(async () => "submitted");
      const browser: FirstListingBrowser = { observeFirstListing, applyFirstListing };

      // 提交复色后停在 recolor_review 并预约 15 分钟后回读，不在同一次扫描内立即查询审核结果。
      expect(await processScheduledFirstListings(database, browser, now)).toBe(true);
      expect(applyFirstListing).toHaveBeenCalledTimes(1);
      expect(applyFirstListing).toHaveBeenCalledWith("shop", expect.objectContaining({ spu: "original-spu" }), "recolor", undefined);
      expect(observeFirstListing).toHaveBeenCalledTimes(1);
      expect(await database.queryOne("SELECT stage, pending_action, manual_required, next_check_at FROM first_listing_runs WHERE attempt_id = 'attempt'"))
        .toEqual({
          stage: "recolor_review",
          pending_action: "recolor",
          manual_required: 0,
          next_check_at: new Date(now.getTime() + 15 * 60_000).toISOString(),
        });

      // 15 分钟后回读遇到「复色审核驳回。」转人工，同时保留 60 分钟后的低频定时查验。
      rejected = true;
      const t15 = new Date(now.getTime() + 15 * 60_000);
      expect(await processScheduledFirstListings(database, browser, t15)).toBe(true);
      expect(await database.queryOne("SELECT stage, pending_action, manual_required, reason, next_check_at FROM first_listing_runs WHERE attempt_id = 'attempt'"))
        .toEqual({
          stage: "recolor_review",
          pending_action: "recolor",
          manual_required: 1,
          reason: "复色审核驳回。",
          next_check_at: new Date(t15.getTime() + 60 * 60_000).toISOString(),
        });

      // 未到 60 分钟不扫描，到期后复色通过则自动清零转人工并推进至改价。
      expect(await processScheduledFirstListings(database, browser, new Date(t15.getTime() + 59 * 60_000))).toBe(false);
      rejected = false;
      recolorVerified = true;
      const t75 = new Date(t15.getTime() + 60 * 60_000);
      expect(await processScheduledFirstListings(database, browser, t75)).toBe(true);
      expect(applyFirstListing.mock.calls.map((call) => call[2])).toEqual(["recolor", "price"]);
      expect(await database.queryOne("SELECT stage, pending_action, manual_required, reason FROM first_listing_runs WHERE attempt_id = 'attempt'"))
        .toEqual({
          stage: "pricing",
          pending_action: "price",
          manual_required: 0,
          reason: "尚未确认各尺码供货价已生效，仅回读核实，暂不补库存。",
        });
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("scheduleManualRecolorReviews 仅补齐复色审核转人工的存量定时计划", async () => {
    const directory = await mkdtemp(join(tmpdir(), "listing-recolor-backfill-"));
    const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir: directory });
    try {
      await prepareShop(database);
      await database.exec(`
        INSERT INTO draft_revisions (revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at)
          VALUES ('rev-stock', 'draft', 2, 'rule', 'hash2', '{}', '${now.toISOString()}'),
                 ('rev-quote', 'draft', 3, 'rule', 'hash3', '{}', '${now.toISOString()}');
        INSERT INTO publication_attempts (attempt_id, draft_id, revision_id, store_id, idempotency_key, request_hash,
          submission_mode, status, product_code, submitted_at, created_at)
          VALUES ('stock-manual', 'draft', 'rev-stock', 'shop', 'stock-manual', 'hash2', 'manual', 'published', 'p2',
            '${now.toISOString()}', '${now.toISOString()}'),
                 ('quote-manual', 'draft', 'rev-quote', 'shop', 'quote-manual', 'hash3', 'manual', 'platform_processing', 'p3',
            '${now.toISOString()}', '${now.toISOString()}');
      `);
      await enrollFirstListing(database, "attempt", "shop", plan);
      await enrollFirstListing(database, "stock-manual", "shop", plan);
      await enrollFirstListing(database, "quote-manual", "shop", plan);
      await database.exec(`
        UPDATE publication_attempts SET status = 'published' WHERE attempt_id = 'attempt';
        UPDATE first_listing_runs SET stage = 'recolor_review', manual_required = 1, next_check_at = NULL, reason = '复色审核驳回。'
          WHERE attempt_id = 'attempt';
        UPDATE first_listing_runs SET stage = 'stock', manual_required = 1, next_check_at = NULL, reason = '库存缺口'
          WHERE attempt_id = 'stock-manual';
        UPDATE first_listing_runs SET stage = 'awaiting_quote', manual_required = 1, next_check_at = NULL, reason = '报价冲突'
          WHERE attempt_id = 'quote-manual';
      `);

      expect(await scheduleManualRecolorReviews(database, now)).toBe(1);
      expect(await scheduleManualRecolorReviews(database, now)).toBe(0);
      expect(await database.query(`
        SELECT attempt_id, next_check_at FROM first_listing_runs ORDER BY attempt_id
      `)).toEqual([
        { attempt_id: "attempt", next_check_at: now.toISOString() },
        { attempt_id: "quote-manual", next_check_at: null },
        { attempt_id: "stock-manual", next_check_at: null },
      ]);
    } finally {
      await database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
