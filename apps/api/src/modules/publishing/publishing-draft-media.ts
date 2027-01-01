import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { type SchemaDatabase } from "../../db/schema-db.js";
import { inspectImage } from "../collection/media-helpers.js";
import { productMediaDir } from "../collection/media-helpers.js";
import {
  readCollectedAssetBytes,
  readCollectedProduct,
  type CollectionServiceConnection,
} from "./collection-service-import.js";
import { getDraft, saveDraftRevision } from "./publishing-drafts.js";
import type { DraftContent } from "./publishing-draft-readiness.js";
import {
  generatedSkcMediaDirectory,
  writeSolidSwatchImage,
  writeSquareImageFromBytes,
} from "./generated-skc-media.js";
import {
  AI_GENERATED_MEDIA_PREFIX,
  MANUAL_DETAIL_MEDIA_PREFIX,
  aiGeneratedMediaDirectory,
  getPlatformProduct,
  listAiGeneratedMedia,
  platformDraftMediaDirectory,
  writePlatformProductRevision,
  type PlatformProductContent,
  type PlatformProductMedia,
} from "./platform-products.js";
import { PublishingRequestError } from "./target-store.js";

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

export async function addPlatformDraftDetailMedia(
  database: SchemaDatabase,
  dataDir: string,
  platformProductId: string,
  input: {
    colorValueId: string;
    body: Uint8Array;
    declaredMimeType: string | undefined;
    now: Date;
  },
) {
  const colorValueId = input.colorValueId.trim();
  if (!colorValueId) {
    throw new PublishingRequestError("invalid_request", "Provide a colorValueId for this detail image.", 400);
  }
  if (!input.body.byteLength || input.body.byteLength > 20 * 1024 * 1024) {
    throw new PublishingRequestError("invalid_media", "Upload an image no larger than 20 MB.", 422);
  }
  let image: ReturnType<typeof inspectImage>;
  try {
    image = inspectImage(input.body, input.declaredMimeType);
  } catch {
    throw new PublishingRequestError("invalid_media", "The uploaded image could not be verified.", 422);
  }
  const current = await getPlatformProduct(database, platformProductId);
  const mediaId = randomUUID();
  const extension = image.mimeType === "image/png" ? "png" : image.mimeType === "image/webp" ? "webp" : "jpg";
  const storagePath = `platform-draft-media/${safeSegment(platformProductId)}/${mediaId}.${extension}`;
  const mediaRoot = productMediaDir(dataDir, "publishing");
  const finalPath = join(mediaRoot, storagePath);
  const temporaryPath = join(mediaRoot, "staging", mediaId);
  mkdirSync(dirname(finalPath), { recursive: true });
  mkdirSync(dirname(temporaryPath), { recursive: true });
  writeFileSync(temporaryPath, input.body);
  renameSync(temporaryPath, finalPath);
  const mediaEntry: PlatformProductMedia = {
    assetRef: finalPath,
    sourceAssetRef: storagePath,
    sourceResourceId: `${MANUAL_DETAIL_MEDIA_PREFIX}${mediaId}`,
    sourceRole: "detail",
    width: image.width,
    height: image.height,
    colorValueId,
  };
  try {
    const nextContent: PlatformProductContent = {
      ...current.content,
      media: [...current.content.media, mediaEntry],
    };
    await writePlatformProductRevision(
      database,
      platformProductId,
      nextContent,
      Number(current.version) + 1,
      input.now,
    );
    return {
      draft: await getPlatformProduct(database, platformProductId),
      media: mediaEntry,
    };
  } catch (error) {
    rmSync(finalPath, { force: true });
    throw error;
  }
}

function resolveExistingMediaPath(assetRef: string, allowedDirs: string[]): string | undefined {
  const resolvedPath = resolve(assetRef);
  if (allowedDirs.some((allowedDir) => resolvedPath.startsWith(`${allowedDir}/`)) && existsSync(resolvedPath)) {
    return resolvedPath;
  }
  const name = basename(assetRef);
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
    return undefined;
  }
  for (const allowedDir of allowedDirs) {
    const candidate = join(allowedDir, name);
    if (candidate.startsWith(`${allowedDir}/`) && existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function sharedMediaDirs(database: SchemaDatabase, dataDir:string, id:string, ai:boolean) {
  const base=await database.queryOne<{id:string}>(`SELECT base.platform_product_id AS id FROM platform_products child
    JOIN platform_products base ON base.shoe_selection_id=child.shoe_selection_id AND base.shoe_store_id=''
    WHERE child.platform_product_id=$1 AND child.shoe_store_id<>''`,[id]);
  return base ? [resolve((ai ? aiGeneratedMediaDirectory : platformDraftMediaDirectory)(dataDir,base.id))] : [];
}

export async function readPlatformDraftMediaFile(
  database: SchemaDatabase,
  dataDir: string,
  platformProductId: string,
  sourceResourceId: string,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const product = await getPlatformProduct(database, platformProductId);
  const media = product.content.media.find((item) =>
    item.sourceResourceId === sourceResourceId
    && (item.sourceResourceId.startsWith(MANUAL_DETAIL_MEDIA_PREFIX)
      || item.sourceResourceId.startsWith(AI_GENERATED_MEDIA_PREFIX)));
  if (!media) {
    throw new PublishingRequestError("not_found", "The draft media file does not exist.", 404);
  }
  const allowedDir = media.sourceResourceId.startsWith(AI_GENERATED_MEDIA_PREFIX)
    ? resolve(aiGeneratedMediaDirectory(dataDir, platformProductId))
    : resolve(platformDraftMediaDirectory(dataDir, platformProductId));
  const resolvedPath = resolveExistingMediaPath(media.assetRef, [allowedDir,...await sharedMediaDirs(database,dataDir,platformProductId,media.sourceResourceId.startsWith(AI_GENERATED_MEDIA_PREFIX))]);
  if (!resolvedPath) {
    throw new PublishingRequestError("not_found", "The draft media file could not be read.", 404);
  }
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(resolvedPath);
  } catch {
    throw new PublishingRequestError("not_found", "The draft media file could not be read.", 404);
  }
  const extension = extname(resolvedPath).toLowerCase();
  const contentType = extension === ".png" ? "image/png" : extension === ".webp" ? "image/webp" : "image/jpeg";
  return { bytes, contentType };
}

export async function readPlatformDraftGeneratedMediaFile(
  database: SchemaDatabase,
  dataDir: string,
  platformProductId: string,
  colorValueId: string,
  slot: string,
  collectionService?: CollectionServiceConnection,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const color = colorValueId.trim();
  if (!color || (slot !== "square" && slot !== "swatch")) {
    throw new PublishingRequestError("invalid_request", "Provide a valid colorValueId and slot (square or swatch).", 400);
  }
  const product = await getPlatformProduct(database, platformProductId);
  const entry = product.content.generatedSkcMedia?.colors.find((item) => item.colorValueId === color);
  const target = entry?.[slot];
  if (!target?.assetRef) {
    throw new PublishingRequestError("not_found", "The generated SKC media does not exist.", 404);
  }
  const generatedDir = resolve(generatedSkcMediaDirectory(dataDir, product.sourceProductId));
  const allowedDirs = [
    generatedDir,
    ...await sharedMediaDirs(database,dataDir,platformProductId,true),
    resolve(aiGeneratedMediaDirectory(dataDir, platformProductId)),
  ];
  const resolvedPath = resolveExistingMediaPath(target.assetRef, allowedDirs);
  if (resolvedPath) {
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(resolvedPath);
    } catch {
      throw new PublishingRequestError("not_found", "The generated SKC media could not be read.", 404);
    }
    const extension = extname(resolvedPath).toLowerCase();
    const contentType = extension === ".png" ? "image/png" : extension === ".webp" ? "image/webp" : "image/jpeg";
    return { bytes, contentType };
  }

  if (slot === "swatch" && target.color) {
    const written = await writeSolidSwatchImage(generatedDir, color, target.color, target.sourceResourceId);
    return { bytes: readFileSync(written.assetRef), contentType: "image/png" };
  }

  if (slot === "square" && collectionService) {
    let resourceRef = product.content.media.find((item) =>
      item.sourceResourceId === target.sourceResourceId
      && item.sourceAssetRef
      && !item.sourceAssetRef.startsWith("ai-generated-media/")
      && !item.sourceAssetRef.startsWith("platform-draft-media/"))?.sourceAssetRef;
    if (!resourceRef) {
      try {
        const collected = await readCollectedProduct(collectionService, product.sourceProductId);
        resourceRef = collected.resources.find((item) => item.resourceId === target.sourceResourceId)?.resourceRef;
      } catch {
        resourceRef = undefined;
      }
    }
    if (resourceRef) {
      try {
        const sourceBytes = await readCollectedAssetBytes(
          collectionService,
          product.sourceProductId,
          resourceRef,
        );
        const generated = await writeSquareImageFromBytes(
          generatedDir,
          color,
          sourceBytes,
          basename(target.assetRef),
        );
        return { bytes: generated.bytes, contentType: "image/jpeg" };
      } catch {
        // Fall through to 404 when source asset fetch or crop fails.
      }
    }
  }

  throw new PublishingRequestError("not_found", "The generated SKC media could not be read.", 404);
}

export async function readPlatformDraftAiMediaFile(
  database: SchemaDatabase,
  dataDir: string,
  platformProductId: string,
  candidateId: string,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  await getPlatformProduct(database, platformProductId);
  const candidates = await listAiGeneratedMedia(database, platformProductId);
  const candidate = candidates.find((item) => item.candidateId === candidateId);
  if (!candidate?.assetRef) {
    throw new PublishingRequestError("not_found", "The AI generated media file does not exist.", 404);
  }
  const allowedDir = resolve(aiGeneratedMediaDirectory(dataDir, platformProductId));
  const resolvedPath = resolveExistingMediaPath(candidate.assetRef, [allowedDir]);
  if (!resolvedPath) {
    throw new PublishingRequestError("not_found", "The AI generated media file could not be read.", 404);
  }
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(resolvedPath);
  } catch {
    throw new PublishingRequestError("not_found", "The AI generated media file could not be read.", 404);
  }
  const extension = extname(resolvedPath).toLowerCase();
  const contentType = extension === ".png" ? "image/png" : extension === ".webp" ? "image/webp" : "image/jpeg";
  return { bytes, contentType };
}

export async function addDraftMedia(
  database: SchemaDatabase,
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
  const context = await database.queryOne<{ storeId: string }>(`
    SELECT task.store_id AS "storeId"
    FROM publishing_drafts draft
    JOIN placement_tasks task ON task.task_id = draft.task_id
    WHERE draft.draft_id = $1
  `, [draftId]);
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
    await database.execute(`
      INSERT INTO store_media (
        store_media_id, draft_id, store_id, source_asset_ref,
        storage_path, width, height, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `, [
      mediaId, draftId, context.storeId, `manual-upload:${mediaId}`,
      storagePath, image.width, image.height, now.toISOString(),
    ]);
    const current = await getDraft(database, draftId);
    const content = structuredClone(current.revision.content) as DraftContent;
    content.media = [...(content.media ?? []), {
      assetRef: storagePath,
      width: image.width,
      height: image.height,
    }];
    return await saveDraftRevision(database, draftId, content, now);
  } catch (error) {
    await database.execute("DELETE FROM store_media WHERE store_media_id = $1", [mediaId]);
    rmSync(finalPath, { force: true });
    throw error;
  }
}
