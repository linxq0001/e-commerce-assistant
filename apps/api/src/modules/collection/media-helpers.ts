import { join } from "node:path";

export function productMediaDir(dataDir: string, subdirectory?: string): string {
  const root = process.env.PRODUCT_MEDIA_DIR?.trim();
  if (!root) return dataDir;
  return subdirectory ? join(root, subdirectory) : join(root);
}

export function redactSensitiveFields<T>(details: T): T {
  return redact(details) as T;
}

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      /authorization|cookie|password|secret|token|profile|path/i.test(key)
        ? "[REDACTED]"
        : redact(item),
    ]),
  );
}

export type SupportedImageMimeType = "image/jpeg" | "image/png" | "image/webp";

export function inspectImage(
  body: Uint8Array,
  declaredMimeType?: string,
): { mimeType: SupportedImageMimeType; width: number; height: number } {
  const mimeType = detectImageMimeType(body);
  if (!mimeType) throw new Error("The original media has an unsupported content type.");
  if (
    declaredMimeType
    && ["image/png", "image/webp", "image/jpeg"].includes(declaredMimeType)
    && declaredMimeType !== mimeType
  ) {
    throw new Error("The original media content does not match its declared MIME type.");
  }
  verifyImageCompleteness(body, mimeType);
  return { mimeType, ...readImageDimensions(body) };
}

function detectImageMimeType(body: Uint8Array): SupportedImageMimeType | undefined {
  if (matches(body, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (
    String.fromCharCode(...body.slice(0, 4)) === "RIFF"
    && String.fromCharCode(...body.slice(8, 12)) === "WEBP"
  ) {
    return "image/webp";
  }
  if (body[0] === 0xff && body[1] === 0xd8) return "image/jpeg";
  return undefined;
}

function verifyImageCompleteness(body: Uint8Array, mimeType: SupportedImageMimeType): void {
  if (mimeType === "image/jpeg" && !matches(body, body.length - 2, [0xff, 0xd9])) {
    throw new Error("The original media file is incomplete.");
  }
  if (
    mimeType === "image/png"
    && !matches(body, body.length - 12, [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44])
  ) {
    throw new Error("The original media file is incomplete.");
  }
  if (mimeType === "image/webp") {
    if (body.length < 12) throw new Error("The original media file is incomplete.");
    const declaredLength =
      new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(4, true) + 8;
    if (declaredLength !== body.length) {
      throw new Error("The original media file is incomplete.");
    }
  }
}

function readImageDimensions(body: Uint8Array): { width: number; height: number } {
  if (body[0] === 0x89 && body[1] === 0x50 && body.length >= 24) {
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (body[0] === 0xff && body[1] === 0xd8) {
    for (let offset = 2; offset + 9 < body.length; ) {
      if (body[offset] !== 0xff) break;
      const marker = body[offset + 1]!;
      const length = (body[offset + 2]! << 8) + body[offset + 3]!;
      if (marker >= 0xc0 && marker <= 0xc3) {
        return {
          height: (body[offset + 5]! << 8) + body[offset + 6]!,
          width: (body[offset + 7]! << 8) + body[offset + 8]!,
        };
      }
      offset += 2 + length;
    }
  }
  if (String.fromCharCode(...body.slice(8, 12)) === "WEBP" && body.length >= 30) {
    const chunk = String.fromCharCode(...body.slice(12, 16));
    if (chunk === "VP8X") {
      return {
        width: 1 + body[24]! + (body[25]! << 8) + (body[26]! << 16),
        height: 1 + body[27]! + (body[28]! << 8) + (body[29]! << 16),
      };
    }
    if (chunk === "VP8L" && body[20] === 0x2f) {
      return {
        width: 1 + body[21]! + ((body[22]! & 0x3f) << 8),
        height: 1 + ((body[22]! & 0xc0) >> 6) + (body[23]! << 2) + ((body[24]! & 0x0f) << 10),
      };
    }
    if (chunk === "VP8 " && body[23] === 0x9d && body[24] === 0x01 && body[25] === 0x2a) {
      return {
        width: (body[26]! + (body[27]! << 8)) & 0x3fff,
        height: (body[28]! + (body[29]! << 8)) & 0x3fff,
      };
    }
  }
  throw new Error("The original media dimensions could not be verified.");
}

export type SupportedVideoMimeType = "video/mp4" | "video/webm";

export function inspectVideo(
  body: Uint8Array,
  declaredMimeType?: string,
): { mimeType: SupportedVideoMimeType } {
  const mimeType = detectVideoMimeType(body);
  if (!mimeType) throw new Error("The original video has an unsupported content type.");
  if (declaredMimeType && declaredMimeType !== mimeType) {
    throw new Error("The original video content does not match its declared MIME type.");
  }
  return { mimeType };
}

function detectVideoMimeType(body: Uint8Array): SupportedVideoMimeType | undefined {
  if (body.length >= 12 && ascii(body, 4, 8) === "ftyp") return "video/mp4";
  if (matches(body, 0, [0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  return undefined;
}

function ascii(body: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...body.slice(start, end));
}

function matches(body: Uint8Array, offset: number, expected: number[]): boolean {
  return offset >= 0 && expected.every((value, index) => body[offset + index] === value);
}
