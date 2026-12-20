import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createPng } from "../../../tests/support/media-fixtures.js";
import type { PublishingPlatformAdapter } from "../src/publishing-browser.js";
import { exceedsColorLimit } from "../src/publishing-draft-readiness.js";
import { createPublishingService } from "../src/service.js";
import { PublishingRequestError } from "../src/target-store.js";
import { startCollectionFixture } from "./collection-fixture.js";

const resources: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(resources.splice(0).map((item) => item.close())));
afterEach(() => vi.unstubAllEnvs());

describe("claim and draft revisions", () => {
  test("claims an editable publishing draft without selecting a store", async () => {
    const baseUrl = await startService();

    const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "publishing-draft-claim" },
      body: JSON.stringify({ sourceProductIds: ["collected-product-1"], platform: "shein-us-marketplace" }),
    });

    expect(claimed.status).toBe(201);
    const { items } = await claimed.json() as { items: Array<{
      draftId: string;
      status: string;
      content: {
        categoryId: string;
        defaults: Record<string, string>;
        skus: Array<{ inventory: number; price: { amount: string; confirmed: boolean } | null }>;
      };
    }> };
    expect(items[0]).toMatchObject({
      draftId: expect.any(String),
      status: "needs_input",
      content: {
        categoryId: "",
        defaults: {
          shipFrom: "",
          warehouse: "",
          currency: "",
          logisticsTemplate: "",
          serviceTemplate: "",
        },
        skus: [expect.objectContaining({ inventory: 0, price: { amount: "99", confirmed: true } })],
      },
    });
    expect((await (await request(baseUrl, "/v1/placement-tasks")).json() as { items: unknown[] }).items).toHaveLength(0);

    const draft = await request(baseUrl, `/v1/platform-drafts/${items[0]!.draftId}`);
    expect(draft.status).toBe(200);
    expect(await draft.json()).toMatchObject({ draftId: items[0]!.draftId, version: 1 });

    const repeated = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "publishing-draft-claim-again" },
      body: JSON.stringify({ sourceProductIds: ["collected-product-1"], platform: "shein-us-marketplace" }),
    });
    expect(repeated.status).toBe(201);
    expect(await repeated.json()).toMatchObject({ items: [{ draftId: items[0]!.draftId, existing: true }] });

    const otherPlatform = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "publishing-draft-other-platform" },
      body: JSON.stringify({ sourceProductIds: ["collected-product-1"], platform: "aliexpress-global" }),
    });
    const otherItems = (await otherPlatform.json() as { items: Array<{ draftId: string }> }).items;
    expect(otherItems[0]!.draftId).not.toBe(items[0]!.draftId);
  });

  test("saves shared publishing fields before a store is selected", async () => {
    const baseUrl = await startService();
    const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "shared-draft-claim" },
      body: JSON.stringify({ sourceProductIds: ["collected-product-1"], platform: "shein-us-marketplace" }),
    });
    const original = (await claimed.json() as { items: Array<{
      draftId: string;
      content: {
        productCode: { value: string; source: string };
        skus: Array<Record<string, unknown>>;
      };
    }> }).items[0]!;
    expect(original.content.productCode).toEqual({ value: "source-1", source: "collected_product" });

    const saved = await request(baseUrl, `/v1/platform-drafts/${original.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "Shared title" },
        description: { value: "Shared description" },
        categoryId: "women-shoes",
        dynamicFields: { brand: { value: "no-brand", source: "platform_rule" } },
        defaults: {
          shipFrom: "CN",
          warehouse: "shared-warehouse",
          currency: "USD",
          logisticsTemplate: "shared-logistics",
          serviceTemplate: "shared-service",
        },
        skus: original.content.skus.map((sku) => ({
          ...sku,
          enabled: true,
          inventory: 180,
          price: { amount: "29.99", confirmed: true },
        })),
      }),
    });

    expect(saved.status).toBe(201);
    expect(await saved.json()).toMatchObject({
      draftId: original.draftId,
      version: 2,
      status: "ready",
      content: {
        categoryId: "women-shoes",
        dynamicFields: { brand: { value: "no-brand", source: "platform_rule" } },
        defaults: { warehouse: "shared-warehouse", logisticsTemplate: "shared-logistics" },
        skus: [expect.objectContaining({ inventory: 180, price: { amount: "29.99", confirmed: true } })],
      },
    });
    expect((await (await request(baseUrl, "/v1/placement-tasks")).json() as { items: unknown[] }).items).toHaveLength(0);
  });

  test("persists only selected platform media in the requested upload order", async () => {
    const baseUrl = await startService();
    const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "media-selection-claim" },
      body: JSON.stringify({ sourceProductIds: ["media-selection-product"], platform: "shein-us-marketplace" }),
    });
    const original = (await claimed.json() as { items: Array<{
      draftId: string;
      content: { media: Array<{ sourceResourceId: string; assetRef: string }> };
    }> }).items[0]!;
    expect(original.content.media.map((media) => media.sourceResourceId)).toEqual(["image-1", "image-2", "image-3"]);

    const saved = await request(baseUrl, `/v1/platform-drafts/${original.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        media: [
          { sourceResourceId: "image-3", assetRef: "/forged/third.jpg" },
          { sourceResourceId: "missing-image" },
          { sourceResourceId: "image-1" },
        ],
      }),
    });

    expect(saved.status).toBe(201);
    const content = (await saved.json() as {
      content: { media: Array<{ sourceResourceId: string; assetRef: string }> };
    }).content;
    expect(content.media.map((media) => media.sourceResourceId)).toEqual(["image-3", "image-1"]);
    expect(content.media[0]?.assetRef).toBe(original.content.media[2]?.assetRef);
  });

  test("preflights selected stores without creating store publishing records", async () => {
    const baseUrl = await startService();
    const readyStoreId = await createReadyStore(baseUrl, "shein-us-marketplace", "preflight-ready");
    const disconnectedStore = await request(baseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "preflight-disconnected" },
      body: JSON.stringify({
        name: "Disconnected store",
        platform: "shein-us-marketplace",
        platformStoreId: "GS-preflight-disconnected",
      }),
    });
    const { storeId: disconnectedStoreId } = await disconnectedStore.json() as { storeId: string };
    const draft = await createReadyPlatformDraft(baseUrl, "preflight-draft");

    const preflight = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/preflight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: [readyStoreId, disconnectedStoreId] }),
    });

    expect(preflight.status).toBe(200);
    expect(await preflight.json()).toMatchObject({
      draftId: draft.draftId,
      revisionId: draft.revisionId,
      items: [
        { storeId: readyStoreId, ok: true, issues: [] },
        { storeId: disconnectedStoreId, ok: false, code: "store_connection_required" },
      ],
    });
    expect((await (await request(baseUrl, "/v1/placement-tasks")).json() as { items: unknown[] }).items).toHaveLength(0);
    expect((await (await request(baseUrl, "/v1/publication-attempts")).json() as { items: unknown[] }).items).toHaveLength(0);
  });

  test("blocks unconfirmed AI compliance fields during preflight and queues after field confirmation", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "compliance-preflight");
    vi.stubEnv("SHEIN_MANUAL_REVIEW_STORE_IDS", storeId);
    const draft = await createReadyPlatformDraft(baseUrl, "compliance-preflight");
    const original = await (await request(baseUrl, `/v1/platform-drafts/${draft.draftId}`)).json() as {
      content: { dynamicFields: Record<string, unknown> };
    };
    const content = {
      ...original.content,
      dynamicFields: {
        ...original.content.dynamicFields,
        certification: { value: "confirmed", source: "ai_suggestion" },
      },
    };
    await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/revisions`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(content),
    });
    const preflight = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/preflight`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ storeIds: [storeId] }),
    });
    expect(await preflight.json()).toMatchObject({ items: [{
      storeId, ok: false, code: "draft_not_ready",
      issues: ["field:certification:ai-review", "field:certification:compliance-source"],
      fieldLabels: { certification: "认证" },
    }] });
    expect((await (await request(baseUrl, "/v1/placement-tasks")).json() as { items: unknown[] }).items).toHaveLength(0);

    content.dynamicFields.certification.source = "manual";
    const saved = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/revisions`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(content),
    });
    const { revisionId } = await saved.json() as { revisionId: string };
    const published = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "confirmed-compliance-publish" },
      body: JSON.stringify({ confirmed: true, revisionId, storeIds: [storeId] }),
    });
    expect(await published.json()).toMatchObject({ items: [{ storeId, ok: true, attemptId: expect.any(String) }] });
  });

  test("uses source-backed field mappings during per-store preflight", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "mapped-preflight");
    const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "mapped-preflight-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const original = (await claimed.json() as { items: Array<{
      draftId: string;
      content: {
        productCode: { value: string; source: string };
        skus: Array<Record<string, unknown>>;
      };
    }> }).items[0]!;
    expect(original.content.productCode).toEqual({ value: "1067223815879", source: "collected_product" });
    const saved = await request(baseUrl, `/v1/platform-drafts/${original.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "Women shoes" },
        description: { value: "Women shoes description" },
        categoryId: "women-shoes-source-map",
        dynamicFields: {
          brand: { value: "no-brand", source: "platform_rule" },
          material: { value: "alloy", source: "manual" },
          occasion: { value: "casual", source: "manual" },
        },
        defaults: {
          shipFrom: "US", warehouse: "shared-warehouse", currency: "USD",
          logisticsTemplate: "shared-logistics", serviceTemplate: "shared-service",
        },
        skus: original.content.skus.map((sku) => ({
          ...sku, enabled: true, inventory: 180,
          price: { amount: "29.99", confirmed: true },
        })),
      }),
    });
    const draft = await saved.json() as { draftId: string };

    const preflight = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/preflight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: [storeId] }),
    });

    expect(await preflight.json()).toMatchObject({
      items: [{ storeId, ok: true, issues: [], sourceMappedFieldCount: 1 }],
    });
  });

  test("passes preflight without a brand when the platform field scheme has no brand field", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "no-brand-preflight");
    const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "no-brand-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const original = (await claimed.json() as { items: Array<{
      draftId: string;
      content: { skus: Array<Record<string, unknown>> };
    }> }).items[0]!;
    const saved = await request(baseUrl, `/v1/platform-drafts/${original.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "Women shoes" },
        description: { value: "Women shoes description" },
        categoryId: "women-shoes-no-brand",
        dynamicFields: {
          material: { value: "alloy", source: "manual" },
          occasion: { value: "casual", source: "manual" },
        },
        defaults: {
          shipFrom: "US", warehouse: "shared-warehouse", currency: "USD",
          logisticsTemplate: "shared-logistics", serviceTemplate: "shared-service",
        },
        skus: original.content.skus.map((sku) => ({
          ...sku, enabled: true, inventory: 180,
          price: { amount: "29.99", confirmed: true },
        })),
      }),
    });
    const draft = await saved.json() as { draftId: string };

    const preflight = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/preflight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: [storeId] }),
    });

    expect(await preflight.json()).toMatchObject({
      items: [{ storeId, ok: true, issues: [] }],
    });
  });

  test("returns store rule labels for the fields that failed preflight", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "issue-label-preflight");
    const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "issue-label-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const original = (await claimed.json() as { items: Array<{
      draftId: string;
      content: { skus: Array<Record<string, unknown>> };
    }> }).items[0]!;
    const saved = await request(baseUrl, `/v1/platform-drafts/${original.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "Women shoes" },
        description: { value: "Women shoes description" },
        categoryId: "women-shoes-source-map",
        dynamicFields: {
          brand: { value: "no-brand", source: "platform_rule" },
          "112": { value: [], source: "manual" },
        },
        defaults: {
          shipFrom: "US", warehouse: "shared-warehouse", currency: "USD",
          logisticsTemplate: "shared-logistics", serviceTemplate: "shared-service",
        },
        skus: original.content.skus.map((sku) => ({
          ...sku, enabled: true, inventory: 180,
          price: { amount: "29.99", confirmed: true },
        })),
      }),
    });
    const draft = await saved.json() as { draftId: string };

    const preflight = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/preflight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: [storeId] }),
    });

    expect(await preflight.json()).toMatchObject({
      items: [{
        storeId,
        ok: false,
        issues: expect.arrayContaining(["field:112:required"]),
        fieldLabels: { "112": "鞋面材质" },
      }],
    });
  });

  test("prepares one category field schema without exposing a store choice", async () => {
    const baseUrl = await startService();
    await createReadyStore(baseUrl, "shein-us-marketplace", "field-schema");
    const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "field-schema-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draft = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!;

    const response = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/field-schema`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "women-shoes-source-map" }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      draftId: draft.draftId,
      categoryId: "women-shoes-source-map",
      fields: expect.arrayContaining([
        expect.objectContaining({ id: "112", control: "ratio-list", required: true }),
        expect.objectContaining({ id: "106", required: false }),
      ]),
      dynamicFields: {
        brand: { value: "no-brand", source: "platform_rule" },
        "112": {
          value: [{ optionId: "pu", ratio: 100 }],
          source: "collected_product",
          evidenceRef: "collected-product:1688-shoe-product#attribute:offer-11",
        },
      },
      sourceMappedFieldIds: ["112"],
    });
    expect((await (await request(baseUrl, `/v1/platform-drafts/${draft.draftId}`)).json() as {
      content: { dynamicFields: Record<string, unknown> };
    }).content.dynamicFields).not.toHaveProperty("106");
  });

  test("uses another connected store when the first cannot provide the shared category fields", async () => {
    const baseUrl = await startService();
    await createReadyStore(baseUrl, "shein-us-marketplace", "fallback-first");
    await createReadyStore(baseUrl, "shein-us-marketplace", "fallback-second");
    const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "fallback-schema-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draft = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!;

    const response = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/field-schema`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "women-shoes-fallback" }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      categoryId: "women-shoes-fallback",
      fields: expect.arrayContaining([expect.objectContaining({ id: "brand" })]),
    });
  });

  test("reuses cached category fields without reading SHEIN again", async () => {
    const baseUrl = await startService();
    await createReadyStore(baseUrl, "shein-us-marketplace", "cached-fields");
    const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "cached-schema-claim" },
      body: JSON.stringify({ sourceProductIds: ["1688-shoe-product"], platform: "shein-us-marketplace" }),
    });
    const draft = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!;
    const path = `/v1/platform-drafts/${draft.draftId}/field-schema`;
    const init = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "women-shoes-cached" }),
    };

    expect((await request(baseUrl, path, init)).status).toBe(200);
    expect((await request(baseUrl, path, init)).status).toBe(200);
  });

  test("opens an incomplete manual draft without preflight or rereading cached rules", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "direct-editor");
    await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "women-shoes-cached" }),
    });
    const draft = await createReadyPlatformDraft(baseUrl, "direct-editor");
    const saved = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/revisions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "women-shoes-cached", description: { value: "" } }),
    });
    const { revisionId } = await saved.json() as { revisionId: string };
    const published = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "direct-editor-publish" },
      body: JSON.stringify({ confirmed: true, revisionId, storeIds: [storeId] }),
    });
    expect(await published.json()).toMatchObject({ items: [{ storeId, ok: true, attemptId: expect.any(String) }] });
    expect((await (await request(baseUrl, "/v1/publication-attempts")).json() as { items: unknown[] }).items)
      .toEqual([expect.objectContaining({ status: "queued", submissionMode: "manual" })]);
  });

  test("applies the merchant non-hazardous declaration to new drafts and ignores AI replacements", async () => {
    const baseUrl = await startService();
    const draft = await createReadyPlatformDraft(baseUrl, "non-hazardous-default");
    const current = await (await request(baseUrl, `/v1/platform-drafts/${draft.draftId}`)).json() as {
      content: { dynamicFields: Record<string, unknown> };
    };
    expect(current).toMatchObject({ content: { dynamicFields: {
      "1002328": { value: "316914660", source: "manual", evidenceRef: "merchant-declaration:non-hazardous" },
    } } });
    const saved = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/revisions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ dynamicFields: { ...current.content.dynamicFields,
        "1002328": { value: "316914660", source: "ai_suggestion" },
      } }),
    });
    expect(await saved.json()).toMatchObject({ content: { dynamicFields: {
      "1002328": { value: "316914660", source: "manual", evidenceRef: "merchant-declaration:non-hazardous" },
    } } });
  });

  test("publishes ready stores and reports disconnected stores independently", async () => {
    const baseUrl = await startService();
    const readyStoreId = await createReadyStore(baseUrl, "shein-us-marketplace", "publish-ready");
    const disconnectedStore = await request(baseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "publish-disconnected" },
      body: JSON.stringify({
        name: "Disconnected store",
        platform: "shein-us-marketplace",
        platformStoreId: "GS-publish-disconnected",
      }),
    });
    const { storeId: disconnectedStoreId } = await disconnectedStore.json() as { storeId: string };
    const draft = await createReadyPlatformDraft(baseUrl, "multi-store-publish");

    const published = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "multi-store-publish" },
      body: JSON.stringify({ confirmed: true, revisionId: draft.revisionId, storeIds: [readyStoreId, disconnectedStoreId] }),
    });

    expect(published.status).toBe(202);
    const publishBody = await published.json() as {
      draftId: string;
      revisionId: string;
      items: Array<{ storeId: string; ok: boolean; attemptId?: string }>;
    };
    expect(publishBody).toMatchObject({
      draftId: draft.draftId,
      revisionId: draft.revisionId,
      items: [
        { storeId: readyStoreId, ok: true, attemptId: expect.any(String) },
        { storeId: disconnectedStoreId, ok: false, code: "store_connection_required" },
      ],
    });
    const attempts = (await (await request(baseUrl, "/v1/publication-attempts")).json() as {
      items: Array<{ draftId: string; storeId: string; status: string }>;
    }).items;
    expect(attempts).toEqual([
      expect.objectContaining({ storeId: readyStoreId, status: "queued" }),
    ]);
    const storeDraft = await (await request(baseUrl, `/v1/drafts/${attempts[0]!.draftId}`)).json() as {
      revision: { content: {
        defaults: Record<string, string>;
        skus: Array<{ inventory: number; price: { amount: string }; storeSku: string }>;
        media: Array<{ sourceResourceId: string; sourceRole: string | null }>;
      } };
    };
    expect(storeDraft.revision.content.defaults).toMatchObject({
      warehouse: "shared-warehouse",
      logisticsTemplate: "shared-logistics",
    });
    expect(storeDraft.revision.content.skus[0]).toMatchObject({
      inventory: 180,
      price: { amount: "29.99" },
      storeSku: expect.any(String),
    });
    expect(storeDraft.revision.content.media[0]).toMatchObject({
      sourceResourceId: "image-1",
      sourceRole: "main",
    });

    const replay = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "multi-store-publish" },
      body: JSON.stringify({ confirmed: true, revisionId: draft.revisionId, storeIds: [readyStoreId, disconnectedStoreId] }),
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(publishBody);
    expect((await (await request(baseUrl, "/v1/publication-attempts")).json() as { items: unknown[] }).items).toHaveLength(1);

    const conflict = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "multi-store-publish" },
      body: JSON.stringify({ confirmed: true, revisionId: draft.revisionId, storeIds: [readyStoreId] }),
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "idempotency_key_reused" });
  });

  test("rejects publication when the draft changed after preflight", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "revision-bound-store");
    const draft = await createReadyPlatformDraft(baseUrl, "revision-bound-draft");
    const preflight = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/preflight`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: [storeId] }),
    });
    const checked = await preflight.json() as { revisionId: string };
    await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/revisions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: { value: "Changed after preflight" } }),
    });

    const published = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "revision-bound-publish" },
      body: JSON.stringify({ confirmed: true, revisionId: checked.revisionId, storeIds: [storeId] }),
    });

    expect(published.status).toBe(409);
    expect(await published.json()).toMatchObject({ code: "draft_revision_changed" });
    expect((await (await request(baseUrl, "/v1/publication-attempts")).json() as { items: unknown[] }).items).toHaveLength(0);
  });

  test("blocks a second active publication for the same draft and store", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "active-store");
    const draft = await createReadyPlatformDraft(baseUrl, "active-draft");
    const first = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "active-first" },
      body: JSON.stringify({ confirmed: true, revisionId: draft.revisionId, storeIds: [storeId] }),
    });
    expect(first.status).toBe(202);
    await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/revisions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: { value: "A newer revision" } }),
    });

    const preflight = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/preflight`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: [storeId] }),
    });

    expect(await preflight.json()).toMatchObject({
      items: [{ storeId, ok: false, code: "publication_already_active" }],
    });
    expect((await (await request(baseUrl, "/v1/publication-attempts")).json() as { items: unknown[] }).items).toHaveLength(1);
  });

  test("continues an existing awaiting-category placement when the draft is published", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "awaiting-category-store");
    const legacyClaim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "awaiting-category-legacy" },
      body: JSON.stringify({ targets: [{ sourceProductId: "collected-product-1", storeId }] }),
    });
    expect(await legacyClaim.json()).toMatchObject({
      items: [{ ok: true, status: "awaiting_category", draftId: null }],
    });
    const draft = await createReadyPlatformDraft(baseUrl, "awaiting-category-draft");

    const published = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "awaiting-category-publish" },
      body: JSON.stringify({ confirmed: true, revisionId: draft.revisionId, storeIds: [storeId] }),
    });

    expect(published.status).toBe(202);
    expect(await published.json()).toMatchObject({
      items: [{ storeId, ok: true, attemptId: expect.any(String) }],
    });
    expect((await (await request(baseUrl, "/v1/placement-tasks")).json() as {
      items: Array<{ status: string; categoryId: string; draftId: string | null }>;
    }).items).toEqual([
      expect.objectContaining({ status: "drafting", categoryId: "necklaces", draftId: expect.any(String) }),
    ]);
  });

  test("claims an editable platform product before dispatching it to a matching store", async () => {
    const baseUrl = await startService();
    const sheinStore = await createReadyStore(baseUrl, "shein-us-marketplace", "platform-pool-shein");
    const aliStore = await createReadyStore(baseUrl, "aliexpress-global", "platform-pool-ali");

    const claimed = await request(baseUrl, "/v1/platform-products/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "platform-pool-claim" },
      body: JSON.stringify({ sourceProductIds: ["collected-product-1"], platform: "shein-us-marketplace" }),
    });
    expect(claimed.status).toBe(201);
    const { items } = await claimed.json() as { items: Array<{ platformProductId: string; content: { title: { value: string } } }> };
    expect(items[0]?.content.title.value).toBeTruthy();
    const platformProductId = items[0]!.platformProductId;
    expect((await (await request(baseUrl, "/v1/placement-tasks")).json() as { items: unknown[] }).items).toHaveLength(0);

    const edited = await request(baseUrl, `/v1/platform-products/${platformProductId}/revisions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: { value: "Edited SHEIN title" }, description: { value: "Edited SHEIN description" } }),
    });
    expect(await edited.json()).toMatchObject({ version: 2, content: { title: { value: "Edited SHEIN title" } } });

    const mismatch = await request(baseUrl, `/v1/platform-products/${platformProductId}/placements`, {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": "wrong-store" },
      body: JSON.stringify({ storeId: aliStore, categoryId: "necklaces" }),
    });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({ code: "platform_mismatch" });

    const dispatched = await request(baseUrl, `/v1/platform-products/${platformProductId}/placements`, {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": "right-store" },
      body: JSON.stringify({ storeId: sheinStore, categoryId: "necklaces" }),
    });
    expect(dispatched.status).toBe(201);
    const dispatchBody = await dispatched.json() as { items: Array<{ draftId: string }> };
    const draft = await (await request(baseUrl, `/v1/drafts/${dispatchBody.items[0]!.draftId}`)).json() as {
      revision: { content: { title: { value: string }; description: { value: string } } };
    };
    expect(draft.revision.content).toMatchObject({
      title: { value: "Edited SHEIN title" }, description: { value: "Edited SHEIN description" },
    });

    const deletedProduct = await request(baseUrl, `/v1/platform-products/${platformProductId}`, { method: "DELETE" });
    expect(deletedProduct.status).toBe(200);
    expect(await deletedProduct.json()).toEqual({ deleted: true, platformProductId });
    expect((await (await request(baseUrl, "/v1/placement-tasks")).json() as { items: unknown[] }).items).toHaveLength(0);
    expect((await request(baseUrl, `/v1/drafts/${dispatchBody.items[0]!.draftId}`)).status).toBe(404);

    expect((await (await request(baseUrl, "/v1/platform-products")).json() as { items: unknown[] }).items).toHaveLength(0);
  });

  test("keeps successful targets when another target fails", async () => {
    const baseUrl = await startService();

    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "partial-store");

    const response = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "partial-claim" },
      body: JSON.stringify({ targets: [
        { sourceProductId: "collected-product-1", storeId, categoryId: "necklaces" },
        { sourceProductId: "collected-product-1", storeId: "missing-store", categoryId: "necklaces" },
      ] }),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ items: [
      { ok: true, status: "drafting", draftId: expect.any(String) },
      { ok: false, code: "not_found" },
    ] });
    const drafts = await request(baseUrl, "/v1/drafts");
    expect((await drafts.json() as { items: unknown[] }).items).toHaveLength(1);
    const tasks = await request(baseUrl, "/v1/placement-tasks");
    expect(await tasks.json()).toMatchObject({ items: [{
      sourceProductId: "collected-product-1", storeId, status: "drafting",
    }] });
    const operations = await request(
      baseUrl,
      "/v1/operations?action=products_claimed&result=failed",
    );
    expect(await operations.json()).toMatchObject({ items: [{
      result: "failed",
      details: { itemCount: 2, successCount: 1, failureCount: 1 },
    }] });
  });

  test("reuses a store category mapping for the same standard category", async () => {
    const baseUrl = await startService();

    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "mapping-store");
    await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "mapped-claim-1" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "collected-product-1", storeId, categoryId: "necklaces",
      }] }),
    });
    const response = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "mapped-claim-2" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "collected-product-2", storeId,
      }] }),
    });

    expect(await response.json()).toMatchObject({ items: [{
      ok: true, status: "drafting", draftId: expect.any(String), categoryReused: true,
    }] });
  });

  test("verifies uploaded replacement media dimensions on the server", async () => {
    const baseUrl = await startService();

    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "media-store");
    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "media-claim" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "collected-product-1", storeId, categoryId: "necklaces",
      }] }),
    });
    const { items } = await claim.json() as { items: Array<{ draftId: string }> };

    const uploaded = await request(baseUrl, `/v1/drafts/${items[0]!.draftId}/media`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: createPng(1400, 1300),
    });

    expect(uploaded.status).toBe(201);
    expect(await uploaded.json()).toMatchObject({ revision: { version: 2, content: {
      media: expect.arrayContaining([expect.objectContaining({ width: 1400, height: 1300 })]),
    } } });

    const invalid = await request(baseUrl, `/v1/drafts/${items[0]!.draftId}/media`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ code: "invalid_media" });
  });

  test("stores uploaded store media under the configured media root", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "media-root-store");
    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "media-root-claim" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "collected-product-1", storeId, categoryId: "necklaces",
      }] }),
    });
    const { items } = await claim.json() as { items: Array<{ draftId: string }> };

    const mediaRoot = await mkdtemp(join(tmpdir(), "publishing-media-root-"));
    process.env.PRODUCT_MEDIA_DIR = mediaRoot;
    try {
      const uploaded = await request(baseUrl, `/v1/drafts/${items[0]!.draftId}/media`, {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: createPng(1200, 1200),
      });
      expect(uploaded.status).toBe(201);
      const body = await uploaded.json() as { revision: { content: {
        media: Array<{ assetRef: string }>;
      } } };
      const assetRef = body.revision.content.media.at(-1)!.assetRef;
      // 店铺上传的图片落在媒体根目录的 publishing 子树下。
      expect(existsSync(join(mediaRoot, "publishing", assetRef))).toBe(true);
    } finally {
      delete process.env.PRODUCT_MEDIA_DIR;
      await rm(mediaRoot, { recursive: true, force: true });
    }
  });

  test("preserves source color and size selections in a store draft", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "women-shoes-variants");
    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "variant-claim" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "classification-product",
        storeId,
        categoryId: "necklaces",
      }] }),
    });
    const { draftId } = (await claim.json() as { items: Array<{ draftId: string }> }).items[0]!;
    const draft = await (await request(baseUrl, `/v1/drafts/${draftId}`)).json() as {
      revision: { content: {
        variantAxes: unknown[];
        skus: Array<{ sourceSkuId: string; selections: unknown[] }>;
      } };
    };

    expect(draft.revision.content.variantAxes).toEqual([{
      axisCode: "color",
      sourceName: "Color",
      platformAttributeId: "",
      platformAttributeLabel: "",
      values: [
        { valueId: "red", sourceLabel: "Red", platformValueId: "", platformValueLabel: "" },
        { valueId: "black", sourceLabel: "Black", platformValueId: "", platformValueLabel: "" },
      ],
    }]);
    expect(draft.revision.content.skus).toEqual(expect.arrayContaining([
      expect.objectContaining({
        sourceSkuId: "classification-product-red",
        selections: [{ axisCode: "color", valueId: "red" }],
      }),
    ]));
  });

  test("prefills SHEIN package fields from dimensions and safe fallbacks", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "package-fields");
    await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "women-shoes-packaging" }),
    });

    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "package-field-claim" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "package-product",
        storeId,
        categoryId: "women-shoes-packaging",
      }] }),
    });
    const { draftId } = (await claim.json() as { items: Array<{ draftId: string }> }).items[0]!;
    const draft = await (await request(baseUrl, `/v1/drafts/${draftId}`)).json() as {
      revision: { content: { dynamicFields: Record<string, unknown>; package?: unknown } };
    };

    expect(draft.revision.content.dynamicFields).toMatchObject({
      packageLength: { value: 30, source: "collected_product" },
      packageWidth: { value: 20, source: "collected_product" },
      packageHeight: { value: 10, source: "collected_product" },
      packageWeight: { value: 500, source: "generated" },
    });
    // 店铺发布草稿还要带上一组商品级包装数值，发布时逐 SKU 填入 SHEIN 的包装信息表。
    expect(draft.revision.content.package).toEqual({
      weightGrams: 500,
      dimensionsCm: { length: 30, width: 20, height: 10 },
      volumeCubicCm: 6000,
      weightSource: "generated",
      dimensionsSource: "collected_product",
    });
  });

  test("keeps a manually edited package weight on the platform draft and its store drafts", async () => {
    const baseUrl = await startService();
    const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "package-weight-claim" },
      body: JSON.stringify({
        sourceProductIds: ["package-product"],
        platform: "shein-us-marketplace",
        categoryId: "women-shoes-packaging",
      }),
    });
    const draftId = (await claimed.json() as { items: Array<{ draftId: string }> }).items[0]!.draftId;

    const saved = await request(baseUrl, `/v1/platform-drafts/${draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ package: { weightGrams: 650 } }),
    });
    expect(saved.status).toBe(201);

    const draft = await (await request(baseUrl, `/v1/platform-drafts/${draftId}`)).json() as {
      content: { package: { weightGrams: number; weightSource: string; size: unknown } };
    };
    expect(draft.content.package).toMatchObject({ weightGrams: 650, weightSource: "manual" });
    // 长宽高没有一起提交时沿用原值，不会被空提交清掉。
    expect(draft.content.package).toMatchObject({
      dimensionsCm: { length: 30, width: 20, height: 10 },
    });
  });

  test("prefills SHEIN package fields with the largest per-SKU packaging", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "sku-package-fields");
    await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "women-shoes-packaging" }),
    });

    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "sku-package-field-claim" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "sku-package-product",
        storeId,
        categoryId: "women-shoes-packaging",
      }] }),
    });
    const { draftId } = (await claim.json() as { items: Array<{ draftId: string }> }).items[0]!;
    const draft = await (await request(baseUrl, `/v1/drafts/${draftId}`)).json() as {
      revision: { content: { dynamicFields: Record<string, unknown> } };
    };

    expect(draft.revision.content.dynamicFields).toMatchObject({
      packageLength: { value: 40, source: "collected_product" },
      packageWidth: { value: 30, source: "collected_product" },
      packageHeight: { value: 16, source: "collected_product" },
      packageWeight: { value: 890, source: "collected_product" },
    });
  });

  test("prefills only source-backed SHEIN attributes and keeps absent optional fields out", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "source-parameter-fields");
    await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "women-shoes-source-map" }),
    });

    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "source-parameter-claim" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "1688-shoe-product",
        storeId,
        categoryId: "women-shoes-source-map",
      }] }),
    });
    const { draftId } = (await claim.json() as { items: Array<{ draftId: string }> }).items[0]!;
    const draft = await (await request(baseUrl, `/v1/drafts/${draftId}`)).json() as {
      revision: { content: { dynamicFields: Record<string, unknown> } };
    };

    expect(draft.revision.content.dynamicFields).toEqual({
      brand: { value: "no-brand", source: "platform_rule" },
      "112": {
        value: [{ optionId: "pu", ratio: 100 }],
        source: "collected_product",
        evidenceRef: "collected-product:1688-shoe-product#attribute:offer-11",
      },
    });
  });

  test("builds equivalent platform-neutral drafts from all three source platforms", async () => {
    const baseUrl = await startService();
    const platforms = ["1688", "shein", "aliexpress"];
    const storeId = await createReadyStore(baseUrl, "aliexpress-global", "neutral-store");
    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "neutral-claim" },
      body: JSON.stringify({ targets: platforms.map((platform, index) => ({
        sourceProductId: `collected-product-${platform}`,
        storeId,
        ...(index === 0 ? { categoryId: "necklaces" } : {}),
      })) }),
    });
    const { items } = await claim.json() as { items: Array<{ draftId: string }> };
    const contents = await Promise.all(items.map(async ({ draftId }) => {
      const response = await request(baseUrl, `/v1/drafts/${draftId}`);
      const draft = await response.json() as { revision: { content: Record<string, unknown> } };
      return comparableDraftContent(draft.revision.content);
    }));

    expect(contents[1]).toEqual(contents[0]);
    expect(contents[2]).toEqual(contents[0]);
  });

  test("creates isolated multi-store drafts and preserves manual revisions", async () => {
    const baseUrl = await startService();

    const aliStore = await createReadyStore(baseUrl, "aliexpress-global", "ali");
    const sheinStore = await createReadyStore(baseUrl, "shein-us-marketplace", "shein");

    const claim = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "claim-1" },
      body: JSON.stringify({ targets: [aliStore, sheinStore].map((storeId) => ({
        sourceProductId: "collected-product-1",
        storeId,
        categoryId: "necklaces",
      })) }),
    });
    expect(claim.status).toBe(201);
    const claimed = await claim.json() as { items: Array<{ draftId: string }> };
    expect(claimed.items).toHaveLength(2);

    const firstDraft = await request(baseUrl, `/v1/drafts/${claimed.items[0]!.draftId}`);
    const draft = await firstDraft.json() as {
      draftId: string;
      status: string;
      revision: { version: number; content: {
        skus: Array<{ storeSku: string; inventory: number }>;
        defaults: { currency: string };
        media: Array<{ assetRef: string; width: number; height: number }>;
      } };
    };
    expect(draft.status).toBe("needs_input");
    expect(draft.revision.version).toBe(1);
    expect(draft.revision.content.skus[0]).toMatchObject({
      storeSku: expect.any(String),
      inventory: 0,
    });
    expect(draft.revision.content.defaults.currency).toBe("USD");
    expect(draft.revision.content.media[0]?.assetRef).toContain("/tmp/collection-resources/");
    expect(draft.revision.content.media).toHaveLength(1);

    const saved = await request(baseUrl, `/v1/drafts/${draft.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "Classic necklace", source: "manual" },
        description: { value: "A timeless fashion necklace.", source: "manual" },
        dynamicFields: {
          brand: { value: "no-brand", source: "platform_rule" },
          material: { value: "alloy", source: "manual" },
        },
        skus: draft.revision.content.skus.map((sku) => ({
          ...sku,
          enabled: true,
          price: { amount: "19.99", currency: "USD", confirmed: true },
        })),
        defaults: {
          shipFrom: "US",
          warehouse: "default",
          currency: "USD",
          logisticsTemplate: "standard",
          serviceTemplate: "standard",
        },
        media: draft.revision.content.media,
      }),
    });
    expect(saved.status).toBe(201);
    expect(await saved.json()).toMatchObject({ status: "ready", revision: { version: 2 } });

    const readyDraft = await (await request(baseUrl, `/v1/drafts/${draft.draftId}`)).json() as {
      revision: { content: Record<string, unknown> & {
        dynamicFields: Record<string, unknown>;
      } };
    };
    const constrained = await request(baseUrl, `/v1/drafts/${draft.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...readyDraft.revision.content,
        dynamicFields: {
          ...readyDraft.revision.content.dynamicFields,
          note: { value: "too-long", source: "manual" },
        },
      }),
    });
    expect(await constrained.json()).toMatchObject({ status: "needs_input" });

    const fakeBarcode = await request(baseUrl, `/v1/drafts/${draft.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...readyDraft.revision.content,
        dynamicFields: {
          ...readyDraft.revision.content.dynamicFields,
          ean: { value: "1234567890123", source: "ai" },
        },
      }),
    });
    expect(await fakeBarcode.json()).toMatchObject({ status: "needs_input" });

    const refreshedRules = await request(baseUrl, `/v1/target-stores/${aliStore}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "necklaces" }),
    });
    expect(refreshedRules.status).toBe(201);
    const invalidatedByRules = await request(baseUrl, `/v1/drafts/${draft.draftId}`);
    expect(await invalidatedByRules.json()).toMatchObject({
      status: "needs_input",
      revision: { content: { dynamicFields: { material: { value: "alloy", source: "manual" } } } },
    });
    const changedDrafts = await request(baseUrl, "/v1/drafts?issue=rule_changed");
    const changedDraftBody = await changedDrafts.json() as { items: Array<Record<string, unknown>> };
    expect(changedDraftBody.items).toHaveLength(1);
    expect(changedDraftBody.items[0]).toMatchObject({
      draftId: draft.draftId,
      ruleChanges: { addedFields: ["occasion"] },
    });

    await request(baseUrl, `/v1/target-stores/${aliStore}/defaults`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        shipFrom: "US", warehouse: "default", currency: "USD",
        logisticsTemplate: "standard", serviceTemplate: "standard",
      }),
    });
    const invalidatedByDefaults = await request(baseUrl, `/v1/drafts/${draft.draftId}`);
    expect(await invalidatedByDefaults.json()).toMatchObject({ status: "needs_input" });

    const forged = await request(baseUrl, `/v1/drafts/${draft.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "Forged ready draft", source: "manual" },
        description: { value: "Should stay blocked.", source: "manual" },
        dynamicFields: {
          brand: { value: "no-brand", source: "platform_rule" },
          material: { value: "wood", source: "manual" },
        },
        skus: draft.revision.content.skus.map((sku) => ({
          ...sku,
          enabled: true,
          inventory: -1,
          price: { amount: "free", confirmed: true },
        })),
        defaults: {
          shipFrom: "forged", warehouse: "forged", currency: "USD",
          logisticsTemplate: "forged", serviceTemplate: "forged",
        },
        media: [{ assetRef: "not-owned.jpg", width: 9999, height: 9999 }],
      }),
    });
    expect(forged.status).toBe(422);
    expect(await forged.json()).toMatchObject({
      code: "invalid_media",
      detail: "A selected image no longer belongs to this draft. Choose the image again.",
    });

    const replay = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "claim-1" },
      body: JSON.stringify({ targets: [aliStore, sheinStore].map((storeId) => ({
        sourceProductId: "collected-product-1", storeId, categoryId: "necklaces",
      })) }),
    });
    expect(replay.status).toBe(200);
    expect((await replay.json() as { items: unknown[] }).items).toHaveLength(2);

  });

  test("deletes a store that only holds pre-publish placements", async () => {
    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "delete-store");
    const claimed = await request(baseUrl, "/v1/platform-products/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "delete-store-claim" },
      body: JSON.stringify({ sourceProductIds: ["collected-product-1"], platform: "shein-us-marketplace" }),
    });
    const claimedBody = await claimed.json() as { items: Array<{ platformProductId: string }> };
    const platformProductId = claimedBody.items[0]!.platformProductId;
    const dispatched = await request(baseUrl, `/v1/platform-products/${platformProductId}/placements`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "delete-store-placement" },
      body: JSON.stringify({ storeId, categoryId: "necklaces" }),
    });
    expect(dispatched.status).toBe(201);
    const { items } = await dispatched.json() as { items: Array<{ draftId: string }> };
    const draftId = items[0]!.draftId;

    const draft = await (await request(baseUrl, `/v1/drafts/${draftId}`)).json() as {
      revision: { content: { productCode?: { value?: string; source?: string } } };
    };
    expect(draft.revision.content.productCode).toEqual({
      value: "source-1",
      source: "collected_product",
    });

    const deleted = await request(baseUrl, `/v1/target-stores/${storeId}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ deleted: true, storeId });
    expect((await (await request(baseUrl, "/v1/placement-tasks")).json() as { items: unknown[] }).items)
      .toHaveLength(0);
    expect((await request(baseUrl, `/v1/drafts/${draftId}`)).status).toBe(404);
    expect((await (await request(baseUrl, "/v1/target-stores")).json() as { items: unknown[] }).items)
      .toHaveLength(0);
  });

  test("resumes an awaiting-connection task after the store is connected", async () => {
    const baseUrl = await startService();

    const created = await request(baseUrl, "/v1/target-stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "late-store" },
      body: JSON.stringify({ name: "Late store", platform: "aliexpress-global" }),
    });
    const { storeId } = await created.json() as { storeId: string };
    const waiting = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "waiting-claim" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "collected-product-1", storeId, categoryId: "necklaces",
      }] }),
    });
    expect(await waiting.json()).toMatchObject({
      items: [expect.objectContaining({ status: "awaiting_connection", draftId: null })],
    });

    await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
    await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "necklaces" }),
    });
    const resumed = await request(baseUrl, "/v1/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "resumed-claim" },
      body: JSON.stringify({ targets: [{
        sourceProductId: "collected-product-1", storeId, categoryId: "necklaces",
      }] }),
    });
    expect(await resumed.json()).toMatchObject({
      items: [expect.objectContaining({ status: "drafting", draftId: expect.any(String) })],
    });
  });

  test("blocks preflight, direct publish, and batch quota exhaustion when store SKC quota is insufficient", async () => {
    const storeQuotas = new Map<string, {
      storeId: string; status: "ok"; isControlled: boolean;
      totalQuota: number; availableQuota: number; usedCount: number;
    }>();
    const baseUrl = await startService({
      readPublishQuotas: async (storeIds) => storeIds.map((storeId) => storeQuotas.get(storeId) ?? {
        storeId, status: "unsupported" as const,
      }),
    });
    const lowStoreId = await createReadyStore(baseUrl, "shein-us-marketplace", "quota-low");
    const highStoreId = await createReadyStore(baseUrl, "shein-us-marketplace", "quota-high");
    storeQuotas.set(lowStoreId, {
      storeId: lowStoreId, status: "ok", isControlled: true, totalQuota: 29, availableQuota: 1, usedCount: 28,
    });
    storeQuotas.set(highStoreId, {
      storeId: highStoreId, status: "ok", isControlled: true, totalQuota: 232, availableQuota: 2, usedCount: 230,
    });

    const claimed1 = await request(baseUrl, "/v1/platform-drafts/claims", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "quota-draft-1-claim" },
      body: JSON.stringify({ sourceProductIds: ["classification-product"], platform: "shein-us-marketplace" }),
    });
    const orig1 = (await claimed1.json() as { items: Array<{ draftId: string; content: { skus: Array<Record<string, unknown>> } }> }).items[0]!;
    const saved1 = await (await request(baseUrl, `/v1/platform-drafts/${orig1.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: { value: "Two SKC shoe 1" },
        description: { value: "Ready shared description" },
        categoryId: "necklaces",
        dynamicFields: {
          brand: { value: "no-brand", source: "platform_rule" },
          material: { value: "alloy", source: "manual" },
          occasion: { value: "casual", source: "manual" },
        },
        skus: orig1.content.skus.map((sku) => ({
          ...sku,
          enabled: true,
          inventory: 100,
          price: { amount: "29.99", confirmed: true },
        })),
      }),
    })).json() as { draftId: string; revisionId: string };

    const preflight = await request(baseUrl, `/v1/platform-drafts/${saved1.draftId}/preflight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: [lowStoreId, highStoreId] }),
    });
    expect(preflight.status).toBe(200);
    expect(await preflight.json()).toMatchObject({
      items: [
        { storeId: lowStoreId, ok: false, code: "store_quota_insufficient" },
        { storeId: highStoreId, ok: true },
      ],
    });

    const directPublish = await request(baseUrl, `/v1/platform-drafts/${saved1.draftId}/publish`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "quota-direct-publish-blocked",
      },
      body: JSON.stringify({
        storeIds: [lowStoreId],
        revisionId: saved1.revisionId,
        confirmed: true,
      }),
    });
    expect(directPublish.status).toBe(202);
    expect(await directPublish.json()).toMatchObject({
      items: [{ storeId: lowStoreId, ok: false, code: "store_quota_insufficient" }],
    });

    // 批量预检会按草稿累计扣减同一店铺的剩余 SKC 额度（highStoreId 仅剩 2，第 1 件 2-SKC 通过后第 2 件 1-SKC 被拦下）。
    const saved2 = await createReadyPlatformDraft(baseUrl, "quota-draft-2");

    const batchPreflight = await request(baseUrl, "/v1/platform-drafts/batch-preflight", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        platform: "shein-us-marketplace",
        drafts: [
          { draftId: saved1.draftId, revisionId: saved1.revisionId },
          { draftId: saved2.draftId, revisionId: saved2.revisionId },
        ],
        storeIds: [highStoreId],
      }),
    });
    expect(batchPreflight.status).toBe(200);
    expect(await batchPreflight.json()).toMatchObject({
      items: [
        { draftId: saved1.draftId, storeId: highStoreId, ok: true },
        { draftId: saved2.draftId, storeId: highStoreId, ok: false, code: "store_quota_insufficient" },
      ],
    });
  });

  test("enforces the 11-image limit per SKC color group instead of across all colors combined", async () => {
    const multiColorWithinLimit = [
      ...Array.from({ length: 8 }, (_, idx) => ({ colorValueId: "apricot", sourceRole: "detail", sourceResourceId: `a-${idx}` })),
      ...Array.from({ length: 8 }, (_, idx) => ({ colorValueId: "black", sourceRole: "detail", sourceResourceId: `b-${idx}` })),
      { colorValueId: "apricot", sourceRole: "square", sourceResourceId: "a-sq" },
      { colorValueId: "apricot", sourceRole: "swatch", sourceResourceId: "a-sw" },
    ];
    expect(exceedsColorLimit(multiColorWithinLimit, 11)).toBe(false);

    const singleColorOverLimit = Array.from({ length: 12 }, (_, idx) => ({
      colorValueId: "apricot", sourceRole: "detail", sourceResourceId: `a-${idx}`,
    }));
    expect(exceedsColorLimit(singleColorOverLimit, 11)).toBe(true);

    const baseUrl = await startService();
    const storeId = await createReadyStore(baseUrl, "shein-us-marketplace", "media-max-store");
    const draft = await createReadyPlatformDraft(baseUrl, "media-max-draft");
    const uploadedIds: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const uploaded = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/media?colorValueId=apricot`, {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: createPng(1000 + index, 1000),
      });
      expect(uploaded.status).toBe(201);
      const uploadedBody = await uploaded.json() as { media: { sourceResourceId: string } };
      uploadedIds.push(uploadedBody.media.sourceResourceId);
    }

    const overSaved = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        media: uploadedIds.map((id) => ({ sourceResourceId: id, colorValueId: "apricot" })),
      }),
    });
    expect(overSaved.status).toBe(201);
    expect(await overSaved.json()).toMatchObject({
      status: "needs_input",
      validationIssues: expect.arrayContaining(["media:maximum-count"]),
    });

    const preflightOver = await request(baseUrl, `/v1/platform-drafts/${draft.draftId}/preflight`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: [storeId] }),
    });
    expect(preflightOver.status).toBe(200);
    expect(await preflightOver.json()).toMatchObject({
      items: [{ storeId, ok: false, issues: expect.arrayContaining(["media:maximum-count"]) }],
    });
  });
});

async function startService(storeServiceOverrides?: Partial<NonNullable<Parameters<typeof createPublishingService>[0]["storeService"]>>) {
  const dataDir = await mkdtemp(join(tmpdir(), "publishing-claims-"));
  const collection = await startCollectionFixture((resource) => resources.push(resource));
  const adapter = (platform: PublishingPlatformAdapter["platform"]): PublishingPlatformAdapter => {
    let ruleReads = 0;
    const categoryRuleReads = new Map<string, number>();
    return {
      platform,
      connect: vi.fn(async () => "connected" as const),
      readRules: vi.fn(async ({ categoryId, platformStoreId }) => {
        ruleReads += 1;
        const categoryReadCount = (categoryRuleReads.get(categoryId) ?? 0) + 1;
        categoryRuleReads.set(categoryId, categoryReadCount);
        if (categoryId === "women-shoes-fallback" && platformStoreId === "GS-fallback-first") {
          throw new PublishingRequestError(
            "store_connection_required",
            "The first connected store is not available.",
            409,
          );
        }
        if (categoryId === "women-shoes-cached" && categoryReadCount > 1) {
          throw new PublishingRequestError(
            "store_connection_required",
            "Cached category fields should avoid another browser read.",
            409,
          );
        }
        const packageFields = categoryId === "women-shoes-packaging" ? [
          { id: "packageLength", label: "含包装尺寸-长(cm)", control: "number" as const, required: true },
          { id: "packageWidth", label: "含包装尺寸-宽(cm)", control: "number" as const, required: true },
          { id: "packageHeight", label: "含包装尺寸-高(cm)", control: "number" as const, required: true },
          { id: "packageWeight", label: "包装重量(g)", control: "number" as const, required: true },
        ] : [];
        const sourceParameterFields = categoryId === "women-shoes-source-map" ? [
          {
            id: "112", label: "鞋面材质", labelEn: "Upper Material",
            control: "ratio-list" as const, required: true, requirement: "required" as const,
            options: ["pu", "canvas"], optionLabels: { pu: "PU / PU", canvas: "帆布 / Canvas" },
          },
          {
            id: "106", label: "鞋尖", labelEn: "Toe", control: "select" as const,
            required: false, requirement: "optional" as const,
            options: ["square"], optionLabels: { square: "方头 / Square Toe" },
          },
        ] : [];
        // 店铺没有授权品牌时平台不下发品牌字段，字段方案里就没有 brand。
        const brandFields = categoryId === "women-shoes-no-brand"
          ? []
          : [{ id: "brand", required: true, options: ["no-brand"] }];
        return {
          parserVersion: `${platform}-fixture-${ruleReads}`,
          categories: [{ id: categoryId, label: categoryId }],
          fields: [
            ...brandFields,
            { id: "material", required: true, options: ["alloy"] },
            { id: "note", required: false, constraints: { maxLength: 5 } },
            { id: "1002328", label: "危险品分类", required: false, options: ["316914660"] },
            { id: "certification", label: "认证", required: false, options: ["confirmed"] },
            ...packageFields,
            ...sourceParameterFields,
            ...(ruleReads > 1
              ? [{ id: "occasion", required: true, options: ["casual"] }]
              : []),
          ],
          media: { minimumWidth: 1000, minimumHeight: 1000, maximumCount: 11 },
        };
      }),
      fillAndVerify: vi.fn(async () => ({ verified: true })),
      submit: vi.fn(async () => ({ state: "platform_processing" as const })),
      syncStatus: vi.fn(async () => ({ state: "not_found" as const })),
    };
  };
  const service = await createPublishingService({
    dataDir,
    token: "publishing-secret",
    adapters: {
      "aliexpress-global": adapter("aliexpress-global"),
      "shein-us-marketplace": adapter("shein-us-marketplace"),
    },
    collectionService: { baseUrl: collection.baseUrl, token: "collection-secret" },
    ...(storeServiceOverrides ? {
      storeService: {
        createStore: async (_body, _key, storeId) => ({ storeId, idempotent: false }),
        deleteStore: async () => undefined,
        setConnectionStatus: async () => undefined,
        startConnectionRecovery: async (storeId) => ({
          recoveryId: `rec-${storeId}`,
          storeId,
          status: "connected",
          detailCode: null,
          attempts: 0,
          lastCheckedAt: null,
          nextCheckAt: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
        }),
        readConnectionRecovery: async () => ({ connectionStatus: "connected", recovery: null }),
        ...storeServiceOverrides,
      },
    } : {}),
  });
  const baseUrl = await listen(service.server);
  resources.push({ close: async () => {
    await close(service.server); await service.close();
    await rm(dataDir, { recursive: true, force: true });
  } });
  return baseUrl;
}

async function createReadyStore(baseUrl: string, platform: string, key: string): Promise<string> {
  const created = await request(baseUrl, "/v1/target-stores", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({
      name: key,
      platform,
      ...(platform === "shein-us-marketplace" ? { platformStoreId: `GS-${key}` } : {}),
    }),
  });
  const { storeId } = await created.json() as { storeId: string };
  await request(baseUrl, `/v1/target-stores/${storeId}/connect`, { method: "POST" });
  await request(baseUrl, `/v1/target-stores/${storeId}/rules`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ categoryId: "necklaces" }),
  });
  await request(baseUrl, `/v1/target-stores/${storeId}/defaults`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      shipFrom: "US", warehouse: "default", currency: "USD",
      logisticsTemplate: "standard", serviceTemplate: "standard",
    }),
  });
  return storeId;
}

async function createReadyPlatformDraft(baseUrl: string, key: string) {
  const claimed = await request(baseUrl, "/v1/platform-drafts/claims", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": `${key}-claim` },
    body: JSON.stringify({ sourceProductIds: ["collected-product-1"], platform: "shein-us-marketplace" }),
  });
  const original = (await claimed.json() as { items: Array<{
    draftId: string;
    content: { skus: Array<Record<string, unknown>> };
  }> }).items[0]!;
  const saved = await request(baseUrl, `/v1/platform-drafts/${original.draftId}/revisions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: { value: "Ready shared title" },
      description: { value: "Ready shared description" },
      categoryId: "necklaces",
      dynamicFields: {
        brand: { value: "no-brand", source: "platform_rule" },
        material: { value: "alloy", source: "manual" },
        occasion: { value: "casual", source: "manual" },
      },
      defaults: {
        shipFrom: "US",
        warehouse: "shared-warehouse",
        currency: "USD",
        logisticsTemplate: "shared-logistics",
        serviceTemplate: "shared-service",
      },
      skus: original.content.skus.map((sku) => ({
        ...sku,
        enabled: true,
        inventory: 180,
        price: { amount: "29.99", confirmed: true },
      })),
    }),
  });
  return await saved.json() as { draftId: string; revisionId: string };
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer publishing-secret", ...init?.headers },
  });
}

function comparableDraftContent(content: Record<string, unknown>) {
  const skus = content.skus as Array<Record<string, unknown>>;
  const media = content.media as Array<Record<string, unknown>>;
  return {
    title: content.title,
    description: content.description,
    sourceTitle: content.sourceTitle,
    dynamicFields: content.dynamicFields,
    defaults: content.defaults,
    skus: skus.map(withoutStoreSku),
    media: media.map(withoutAssetRefs),
  };
}

function withoutStoreSku(sku: Record<string, unknown>) {
  const comparable = { ...sku };
  delete comparable.storeSku;
  delete comparable.sourceSkuId;
  return comparable;
}

function withoutAssetRefs(asset: Record<string, unknown>) {
  const comparable = { ...asset };
  delete comparable.assetRef;
  delete comparable.sourceAssetRef;
  return comparable;
}
