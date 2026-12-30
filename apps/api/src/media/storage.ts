import { createHash, randomUUID } from "node:crypto";
import { createReadStream, type ReadStream } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import type { MediaUploadResponse } from "@commerce/contracts";
import type { AppDatabase } from "../db/pool.js";
import { platformMedia } from "../db/schema/platform.js";
import { AppError } from "../middleware/errors.js";

const ALLOWED_MIME_EXTENSIONS: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/octet-stream": ".bin",
};

function sanitizeScope(scope: string | undefined): string {
  const cleaned = (scope ?? "general").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 48) : "general";
}

function resolveExtension(filename: string | undefined, mimeType: string): string {
  const rawExt = filename ? extname(filename).toLowerCase() : "";
  if (/^\.[a-z0-9]{1,8}$/.test(rawExt)) {
    return rawExt;
  }
  return ALLOWED_MIME_EXTENSIONS[mimeType] ?? ".bin";
}

export interface MediaStreamInfo {
  stream: ReadStream;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  relativePath: string;
}

export interface MediaStorage {
  saveMedia: (input: {
    bytes: Uint8Array;
    mimeType: string;
    filename?: string;
    scope?: string;
  }) => Promise<MediaUploadResponse>;
  findExistingByHashes: (
    hashes: readonly string[],
  ) => Promise<Record<string, MediaUploadResponse>>;
  readMedia: (
    mediaId: string,
  ) => Promise<{ bytes: Buffer; mimeType: string; relativePath: string } | null>;
  openMediaStream: (mediaId: string) => Promise<MediaStreamInfo | null>;
}

async function fileExists(absolutePath: string): Promise<boolean> {
  try {
    await access(absolutePath);
    return true;
  } catch {
    return false;
  }
}

export function createMediaStorage(db: AppDatabase, baseDir: string): MediaStorage {
  const rootDir = resolve(baseDir);

  return {
    async saveMedia(input) {
      if (input.bytes.byteLength === 0) {
        throw new AppError({
          status: 400,
          code: "empty_media_payload",
          title: "Empty file",
          detail: "Uploaded file payload cannot be empty.",
        });
      }

      const mimeType = input.mimeType || "application/octet-stream";
      const sha256 = createHash("sha256").update(input.bytes).digest("hex");

      const [existing] = await db
        .select()
        .from(platformMedia)
        .where(and(eq(platformMedia.sha256, sha256), eq(platformMedia.mimeType, mimeType)))
        .limit(1);
      if (existing) {
        const existingAbsPath = resolve(rootDir, existing.relativePath);
        if (existingAbsPath.startsWith(rootDir) && (await fileExists(existingAbsPath))) {
          return {
            mediaId: existing.mediaId,
            relativePath: existing.relativePath,
            sha256: existing.sha256,
            sizeBytes: existing.sizeBytes,
            mimeType: existing.mimeType,
            url: `/api/worker/media/${existing.mediaId}`,
          };
        }
      }

      const mediaId = randomUUID();
      const scope = sanitizeScope(input.scope);
      const ext = resolveExtension(input.filename, mimeType);
      const relativePath = `${scope}/${mediaId}${ext}`;
      const absolutePath = resolve(rootDir, relativePath);

      if (!absolutePath.startsWith(rootDir)) {
        throw new AppError({
          status: 400,
          code: "invalid_media_path",
          title: "Invalid media path",
          detail: "Media path escaped storage root.",
        });
      }

      await mkdir(join(rootDir, scope), { recursive: true });
      await writeFile(absolutePath, input.bytes);

      const sizeBytes = input.bytes.byteLength;

      await db.insert(platformMedia).values({
        mediaId,
        relativePath,
        mimeType,
        sizeBytes,
        sha256,
      });

      return {
        mediaId,
        relativePath,
        sha256,
        sizeBytes,
        mimeType,
        url: `/api/worker/media/${mediaId}`,
      };
    },

    async findExistingByHashes(hashes) {
      const uniqueHashes = [...new Set(hashes.map((hash) => hash.trim()).filter(Boolean))];
      if (uniqueHashes.length === 0) {
        return {};
      }
      const rows = await db
        .select()
        .from(platformMedia)
        .where(inArray(platformMedia.sha256, uniqueHashes));

      const existing: Record<string, MediaUploadResponse> = {};
      for (const row of rows) {
        if (existing[row.sha256]) {
          continue;
        }
        const absolutePath = resolve(rootDir, row.relativePath);
        if (!absolutePath.startsWith(rootDir) || !(await fileExists(absolutePath))) {
          continue;
        }
        existing[row.sha256] = {
          mediaId: row.mediaId,
          relativePath: row.relativePath,
          sha256: row.sha256,
          sizeBytes: row.sizeBytes,
          mimeType: row.mimeType,
          url: `/api/worker/media/${row.mediaId}`,
        };
      }
      return existing;
    },

    async readMedia(mediaId) {
      const [row] = await db
        .select()
        .from(platformMedia)
        .where(eq(platformMedia.mediaId, mediaId))
        .limit(1);
      if (!row) {
        return null;
      }

      const absolutePath = resolve(rootDir, row.relativePath);
      if (!absolutePath.startsWith(rootDir)) {
        return null;
      }
      const bytes = await readFile(absolutePath);
      return {
        bytes,
        mimeType: row.mimeType,
        relativePath: row.relativePath,
      };
    },

    async openMediaStream(mediaId) {
      const [row] = await db
        .select()
        .from(platformMedia)
        .where(eq(platformMedia.mediaId, mediaId))
        .limit(1);
      if (!row) {
        return null;
      }

      const absolutePath = resolve(rootDir, row.relativePath);
      if (!absolutePath.startsWith(rootDir) || !(await fileExists(absolutePath))) {
        return null;
      }
      return {
        stream: createReadStream(absolutePath),
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        sha256: row.sha256,
        relativePath: row.relativePath,
      };
    },
  };
}
