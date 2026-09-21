export type SupportedVideoMimeType = "video/mp4" | "video/webm";

export function inspectVideo(
  body: Uint8Array,
  declaredMimeType?: string,
): { mimeType: SupportedVideoMimeType } {
  const mimeType = detectMimeType(body);
  if (!mimeType) throw new Error("The original video has an unsupported content type.");
  if (declaredMimeType && declaredMimeType !== mimeType) {
    throw new Error("The original video content does not match its declared MIME type.");
  }
  return { mimeType };
}

function detectMimeType(body: Uint8Array): SupportedVideoMimeType | undefined {
  if (body.length >= 12 && ascii(body, 4, 8) === "ftyp") return "video/mp4";
  if (matches(body, [0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  return undefined;
}

function ascii(body: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...body.slice(start, end));
}

function matches(body: Uint8Array, expected: number[]): boolean {
  return expected.every((value, index) => body[index] === value);
}
