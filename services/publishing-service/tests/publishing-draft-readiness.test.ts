import { openAsyncServiceDatabase, type AsyncServiceDatabase } from "@commerce/service-runtime";
import { afterEach, describe, expect, it, test, vi } from "vitest";
import {
  applyAutoConfirmedAiAttributes,
  evaluateComplianceIssues,
  evaluateRequiredAiDraftFields,
  evaluateSheinAiAttributes,
  evaluateSheinAiReviewIssues,
  prepareDraftContent,
  sheinAiReviewMode,
} from "../src/publishing-draft-readiness.js";

describe("publishing draft readiness", () => {
  test("refreshes a moved media path without dropping its source and SKC metadata", async () => {
    const database = await createDatabase();
    await database.execute(`
      INSERT INTO store_media (
        store_media_id, draft_id, store_id, source_asset_ref,
        storage_path, width, height, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `, [
      "media-1",
      "draft-1",
      "store-1",
      "skc/black/images/black.jpg",
      "/current/resources/skc/black/images/black.jpg",
      1200,
      1200,
      "2026-09-17T00:00:00.000Z",
    ]);

    const content = await prepareDraftContent(database, "draft-1", {
      media: [{
        assetRef: "/stale/resources/skc/black/images/black.jpg",
        sourceAssetRef: "skc/black/images/black.jpg",
        sourceResourceId: "image-black",
        sourceRole: "sku",
        colorValueId: "black",
        width: 800,
        height: 800,
      }],
    });

    expect(content.media).toEqual([{
      assetRef: "/current/resources/skc/black/images/black.jpg",
      sourceAssetRef: "skc/black/images/black.jpg",
      sourceResourceId: "image-black",
      sourceRole: "sku",
      colorValueId: "black",
      width: 1200,
      height: 1200,
    }]);
    await database.close();
  });

  test("rejects media that does not belong to the draft", async () => {
    const database = await createDatabase();

    await expect(prepareDraftContent(database, "draft-1", {
      media: [{ assetRef: "/unowned/image.jpg", width: 9999, height: 9999 }],
    })).rejects.toThrowError(expect.objectContaining({
      code: "invalid_media",
      status: 422,
      message: "A selected image no longer belongs to this draft. Choose the image again.",
    }));
    await database.close();
  });
});

let readinessSeq = 0;

async function createDatabase(): Promise<AsyncServiceDatabase> {
  readinessSeq += 1;
  const database = await openAsyncServiceDatabase(
    { serviceName: "publishing-readiness-test", apiTitle: "Readiness Test" },
    { dataDir: `/tmp/publishing-readiness-${readinessSeq}` },
  );
  await database.exec(`
    DROP TABLE IF EXISTS store_media, publishing_drafts, placement_tasks, target_stores;
    CREATE TABLE target_stores (
      store_id TEXT PRIMARY KEY,
      defaults_json TEXT NOT NULL
    );
    CREATE TABLE placement_tasks (
      task_id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL
    );
    CREATE TABLE publishing_drafts (
      draft_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL
    );
    CREATE TABLE store_media (
      store_media_id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      source_asset_ref TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO target_stores (store_id, defaults_json)
    VALUES ('store-1', '{"currency":"USD","warehouse":"default"}');
    INSERT INTO placement_tasks (task_id, store_id)
    VALUES ('task-1', 'store-1');
    INSERT INTO publishing_drafts (draft_id, task_id)
    VALUES ('draft-1', 'task-1');
  `);
  return database;
}

afterEach(() => vi.unstubAllEnvs());

describe("SHEIN draft review", () => {
  const rules = {
    fields: [
      { id: "toe", required: true, options: ["round"] },
      { id: "closure", required: true, options: ["zip"] },
      { id: "origin", labelEn: "Country of Origin", required: true, options: ["cn"] },
      { id: "upper_material", label: "鞋面材质", labelEn: "Upper Material", required: true, options: ["mesh", "pu"] },
      { id: "occasion", required: false, options: ["casual"] },
      { id: "style", required: false, options: ["classic"] },
      { id: "heel", required: false, options: ["block"] },
    ],
  };

  it("adopts legal high and medium values including material, skips optional exceptions and flags compliance/required gaps", () => {
    const result = evaluateSheinAiAttributes({
      toe: { source: "ai_suggestion", confidence: "medium", value: "round" },
      closure: { source: "auto_confirmed", confidence: "high", value: "other" },
      origin: { source: "ai_suggestion", confidence: "high", value: "cn" },
      upper_material: { source: "ai_suggestion", confidence: "high", value: "mesh" },
      occasion: { source: "ai_suggestion", confidence: "low", value: "casual" },
      style: { source: "ai_suggestion", confidence: "high", value: "classic" },
      heel: { source: "ai_suggestion", confidence: "high", value: "unknown" },
    }, rules, "auto");

    expect(Object.keys(result.fields)).toEqual(["toe", "upper_material", "style"]);
    expect(result.fields.toe?.source).toBe("auto_confirmed");
    expect(result.fields.upper_material?.source).toBe("auto_confirmed");
    expect(result.fields.style?.source).toBe("auto_confirmed");
    expect(result.issues).toEqual(["field:closure:ai-review", "field:origin:ai-review"]);
    expect(evaluateRequiredAiDraftFields(result.fields, rules))
      .toEqual(["field:closure:required", "field:origin:required"]);
    expect(evaluateComplianceIssues(result.fields, rules)).toEqual([]);
  });

  it("requires manual confirmation for material when confidence is low or review mode is manual", () => {
    const lowConfidence = evaluateSheinAiAttributes({
      upper_material: { source: "ai_suggestion", confidence: "low", value: "mesh" },
    }, rules, "auto");
    expect(lowConfidence.fields.upper_material).toBeUndefined();
    expect(lowConfidence.issues).toEqual(["field:upper_material:ai-review"]);

    const manualMode = evaluateSheinAiAttributes({
      upper_material: { source: "ai_suggestion", confidence: "high", value: "mesh" },
    }, rules, "manual");
    expect(manualMode.issues).toEqual(["field:upper_material:ai-review"]);
  });

  it("projects eligible material AI suggestions to auto_confirmed without dropping low-confidence or compliance fields", () => {
    const input = {
      upper_material: { source: "ai_suggestion", confidence: "high", value: "mesh" },
      occasion: { source: "ai_suggestion", confidence: "low", value: "casual" },
      origin: { source: "ai_suggestion", confidence: "high", value: "cn" },
    };
    const autoProjected = applyAutoConfirmedAiAttributes(input, rules, "auto");
    expect(autoProjected).toEqual({
      upper_material: { source: "auto_confirmed", confidence: "high", value: "mesh" },
      occasion: { source: "ai_suggestion", confidence: "low", value: "casual" },
      origin: { source: "ai_suggestion", confidence: "high", value: "cn" },
    });

    const manualProjected = applyAutoConfirmedAiAttributes(input, rules, "manual");
    expect(manualProjected).toEqual(input);
  });

  it("honors store overrides and requires manual confirmation in strict mode", () => {
    vi.stubEnv("SHEIN_AI_REVIEW_MODE", "manual");
    vi.stubEnv("SHEIN_AUTO_REVIEW_STORE_IDS", "store-2, store-3");
    vi.stubEnv("SHEIN_MANUAL_REVIEW_STORE_IDS", "store-3");
    expect(sheinAiReviewMode()).toBe("manual");
    expect(sheinAiReviewMode("store-2")).toBe("auto");
    expect(sheinAiReviewMode("store-3")).toBe("manual");
    expect(evaluateSheinAiAttributes({
      toe: { source: "auto_confirmed", confidence: "high", value: "round" },
      origin: { source: "manual_confirmed", value: "cn" },
    }, rules, "manual").issues).toEqual(["field:toe:ai-review"]);

    const content = {
      title: { value: "Loafers", source: "ai_suggestion" },
      description: { value: "Casual loafers.", source: "ai_suggestion" },
      categoryId: "shoes",
      categoryResolution: {
        resolvedAt: "2026-12-19",
        confidence: "medium" as const,
        source: "ai" as const,
        selectedCategoryId: "shoes",
        candidates: [],
        evidence: [],
      },
    };
    expect(evaluateSheinAiReviewIssues(content, { status: "auto_confirmed" }, "auto")).toEqual([]);
    expect(evaluateSheinAiReviewIssues(content, { status: "auto_confirmed" }, "manual")).toEqual(["copy:ai-pending"]);
    expect(evaluateSheinAiReviewIssues(content, { status: "manual_confirmed" }, "manual")).toEqual([]);
    expect(evaluateSheinAiReviewIssues({
      ...content, categoryResolution: { ...content.categoryResolution, confidence: "low" },
    }, { status: "auto_confirmed" }, "auto")).toEqual(["category:ai-review"]);
  });
});
