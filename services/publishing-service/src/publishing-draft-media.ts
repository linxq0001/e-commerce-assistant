import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { inspectImage } from "@commerce/service-runtime";
import { productMediaDir } from "@commerce/service-runtime";
import { getDraft, saveDraftRevision } from "./publishing-drafts.js";
import type { DraftContent } from "./publishing-draft-readiness.js";
import { PublishingRequestError } from "./target-store.js";

export function addDraftMedia(
  database: DatabaseSync,
  dataDir: string,
  draftId: string,
  body: Uint8Array,
  declaredMimeType: string | undefined,
  now: Date,
) {
  if (!body.byteLength || body.byteLength > 20 * 1024 * 1024) {
    throw new PublishingRequestError("invalid_media", "Upload an image no larger than 20 MB.", 422);
  }
  let image: ReturnType<typeof inspectImage>;
  try {
    image = inspectImage(body, declaredMimeType);
  } catch {
    throw new PublishingRequestError("invalid_media", "The uploaded image could not be verified.", 422);
  }
  const context = database.prepare(`
    SELECT task.store_id AS storeId
    FROM publishing_drafts draft
    JOIN placement_tasks task ON task.task_id = draft.task_id
    WHERE draft.draft_id = ?
  `).get(draftId) as { storeId: string } | undefined;
  if (!context) throw new PublishingRequestError("not_found", "The publishing draft does not exist.", 404);
  const mediaId = randomUUID();
  const extension = image.mimeType === "image/png" ? "png" : image.mimeType === "image/webp" ? "webp" : "jpg";
  const storagePath = `store-media/${context.storeId}/${draftId}/${mediaId}.${extension}`;
  // 店铺上传的图片属于商品媒体，落在媒体根目录的发布子树下。
  const mediaDir = productMediaDir(dataDir, "publishing");
  const finalPath = join(mediaDir, storagePath);
  const temporaryPath = join(mediaDir, "staging", mediaId);
  mkdirSync(dirname(finalPath), { recursive: true });
  mkdirSync(dirname(temporaryPath), { recursive: true });
  writeFileSync(temporaryPath, body);
  renameSync(temporaryPath, finalPath);
  try {
    database.prepare(`
      INSERT INTO store_media (
        store_media_id, draft_id, store_id, source_asset_ref,
        storage_path, width, height, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      mediaId, draftId, context.storeId, `manual-upload:${mediaId}`,
      storagePath, image.width, image.height, now.toISOString(),
    );
    const current = getDraft(database, draftId);
    const content = structuredClone(current.revision.content) as DraftContent;
    content.media = [...(content.media ?? []), {
      assetRef: storagePath,
      width: image.width,
      height: image.height,
    }];
    return saveDraftRevision(database, draftId, content, now);
  } catch (error) {
    database.prepare("DELETE FROM store_media WHERE store_media_id = ?").run(mediaId);
    rmSync(finalPath, { force: true });
    throw error;
  }
}
