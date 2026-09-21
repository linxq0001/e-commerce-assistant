import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function GET(_request: Request, context: { params: Promise<{ attemptId: string }> }) {
  const { attemptId } = await context.params;
  const response = await publishingServiceFetch("/v1/publication-attempts?limit=100");
  if (!response.ok) return new Response("Unavailable", { status: 503 });
  const body = await response.json() as { items?: Array<{ attemptId?: string; browserChallenge?: { screenshotFilePath?: string } }> };
  const path = body.items?.find((item) => item.attemptId === attemptId)?.browserChallenge?.screenshotFilePath;
  if (!path || !isAbsolute(path)) return new Response("Not found", { status: 404 });
  try {
    const metadata = await stat(path);
    if (!metadata.isFile() || metadata.size > 10 * 1024 * 1024) return new Response("Not found", { status: 404 });
    const mimeType = ({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" } as Record<string, string>)[extname(path).toLowerCase()];
    if (!mimeType) return new Response("Not found", { status: 404 });
    const file = await readFile(path);
    if (!hasImageSignature(file, mimeType)) return new Response("Not found", { status: 404 });
    return new Response(file, { headers: { "content-type": mimeType, "cache-control": "no-store" } });
  } catch { return new Response("Not found", { status: 404 }); }
}

function hasImageSignature(file: Uint8Array, mimeType: string): boolean {
  if (mimeType === "image/png") return file.length >= 8 &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => file[index] === byte);
  if (mimeType === "image/jpeg") return file[0] === 0xff && file[1] === 0xd8;
  return file.length >= 12 && new TextDecoder().decode(file.slice(0, 4)) === "RIFF" &&
    new TextDecoder().decode(file.slice(8, 12)) === "WEBP";
}
