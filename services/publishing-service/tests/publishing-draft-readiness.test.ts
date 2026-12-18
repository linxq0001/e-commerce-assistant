import { openAsyncServiceDatabase, type AsyncServiceDatabase } from "@commerce/service-runtime";
import { describe, expect, test } from "vitest";
import { prepareDraftContent } from "../src/publishing-draft-readiness.js";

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
