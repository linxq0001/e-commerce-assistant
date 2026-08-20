export type SupportedImageMimeType = "image/jpeg" | "image/png" | "image/webp";

export function inspectImage(
  body: Uint8Array,
  declaredMimeType?: string,
): { mimeType: SupportedImageMimeType; width: number; height: number } {
  const mimeType = detectMimeType(body);
  if (!mimeType) throw new Error("The original media has an unsupported content type.");
  if (declaredMimeType && ["image/png", "image/webp", "image/jpeg"].includes(declaredMimeType) &&
    declaredMimeType !== mimeType) {
    throw new Error("The original media content does not match its declared MIME type.");
  }
  return { mimeType, ...readDimensions(body) };
}

function detectMimeType(body: Uint8Array): SupportedImageMimeType | undefined {
  if (body[0] === 0x89 && body[1] === 0x50) return "image/png";
  if (String.fromCharCode(...body.slice(8, 12)) === "WEBP") return "image/webp";
  if (body[0] === 0xff && body[1] === 0xd8) return "image/jpeg";
  return undefined;
}

function readDimensions(body: Uint8Array): { width: number; height: number } {
  if (body[0] === 0x89 && body[1] === 0x50 && body.length >= 24) {
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (body[0] === 0xff && body[1] === 0xd8) {
    for (let offset = 2; offset + 9 < body.length;) {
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
