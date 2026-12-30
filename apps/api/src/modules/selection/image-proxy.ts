import { AppError } from "../../middleware/errors.js";
import { sheinImageUrls } from "../collection/shein-image-urls.js";

const ALLOWED_HOST_SUFFIXES = [
  "ltwebstatic.com",
  "shein.com",
  "sheincorp.com",
  "geiwohuo.com",
  "alicdn.com",
] as const;

const SHEIN_HOST_SUFFIXES = [
  "ltwebstatic.com",
  "shein.com",
  "sheincorp.com",
  "geiwohuo.com",
] as const;

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 2;
const FETCH_TIMEOUT_MS = 12_000;

function matchesSuffix(hostname: string, suffixes: readonly string[]): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  return suffixes.some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`));
}

export function isAllowedImageProxyUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (parsed.port && parsed.port !== "80" && parsed.port !== "443") {
    return null;
  }
  if (!matchesSuffix(parsed.hostname, ALLOWED_HOST_SUFFIXES)) {
    return null;
  }
  return parsed;
}

export function buildProxyCandidateUrls(parsed: URL): string[] {
  const candidates: string[] = [];
  const pushUnique = (value: string) => {
    if (value && !candidates.includes(value)) {
      candidates.push(value);
    }
  };

  const httpsUrl = parsed.protocol === "http:"
    ? new URL(parsed.toString().replace(/^http:/i, "https:"))
    : parsed;

  // Prefer the exact requested URL (upgraded to HTTPS) first, then try SHEIN original/thumbnail variants.
  pushUnique(httpsUrl.toString());
  for (const variant of sheinImageUrls(httpsUrl.toString())) {
    pushUnique(variant);
  }
  if (parsed.protocol === "http:") {
    pushUnique(parsed.toString());
  }
  return candidates;
}

function sniffImageContentType(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12
    && Buffer.from(bytes.subarray(0, 4)).toString("ascii") === "RIFF"
    && Buffer.from(bytes.subarray(8, 12)).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (
    bytes.length >= 6
    && (Buffer.from(bytes.subarray(0, 6)).toString("ascii") === "GIF87a"
      || Buffer.from(bytes.subarray(0, 6)).toString("ascii") === "GIF89a")
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12
    && Buffer.from(bytes.subarray(4, 8)).toString("ascii") === "ftyp"
    && (Buffer.from(bytes.subarray(8, 12)).toString("ascii") === "avif"
      || Buffer.from(bytes.subarray(8, 12)).toString("ascii") === "avis")
  ) {
    return "image/avif";
  }
  return null;
}

async function fetchWithSafeRedirects(
  startUrl: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<Response> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetchImpl(currentUrl, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || hop === MAX_REDIRECTS) {
        return response;
      }
      const nextParsed = isAllowedImageProxyUrl(new URL(location, currentUrl).toString());
      if (!nextParsed) {
        throw new AppError({
          status: 400,
          code: "invalid_image_url",
          title: "Invalid image URL",
          detail: "Redirected image host is not in the allowed CDN list.",
        });
      }
      currentUrl = nextParsed.toString();
      continue;
    }
    return response;
  }
  throw new AppError({
    status: 502,
    code: "image_proxy_failed",
    title: "Image proxy failed",
    detail: "Too many image redirects.",
  });
}

export async function fetchProxiedImage(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const parsed = isAllowedImageProxyUrl(rawUrl);
  if (!parsed) {
    throw new AppError({
      status: 400,
      code: "invalid_image_url",
      title: "Invalid image URL",
      detail: "Image URL is invalid or host is not allowed.",
    });
  }

  const candidateUrls = buildProxyCandidateUrls(parsed);
  const isSheinHost = matchesSuffix(parsed.hostname, SHEIN_HOST_SUFFIXES);
  const baseHeaders: Record<string, string> = {
    accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    "user-agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  };

  let lastStatus = 0;
  for (const targetUrl of candidateUrls) {
    const headerVariants = isSheinHost
      ? [baseHeaders, { ...baseHeaders, referer: "https://us.shein.com/" }]
      : [baseHeaders];

    for (const headers of headerVariants) {
      let response: Response;
      try {
        response = await fetchWithSafeRedirects(targetUrl, headers, fetchImpl);
      } catch (error) {
        if (error instanceof AppError) throw error;
        continue;
      }
      if (!response.ok) {
        lastStatus = response.status;
        if (response.status === 401 || response.status === 403) {
          continue;
        }
        break;
      }

      const contentLengthHeader = Number(response.headers.get("content-length") ?? "0");
      if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_IMAGE_BYTES) {
        throw new AppError({
          status: 413,
          code: "image_too_large",
          title: "Image too large",
          detail: "Upstream image exceeds size limit.",
        });
      }

      const arrayBuffer = await response.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      if (bytes.byteLength === 0) continue;
      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        throw new AppError({
          status: 413,
          code: "image_too_large",
          title: "Image too large",
          detail: "Upstream image exceeds size limit.",
        });
      }

      const headerContentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      const contentType = headerContentType.startsWith("image/")
        ? headerContentType
        : sniffImageContentType(bytes);
      if (!contentType) continue;

      return { bytes, contentType };
    }
  }

  throw new AppError({
    status: 502,
    code: "image_proxy_failed",
    title: "Image proxy failed",
    detail: lastStatus > 0
      ? `Upstream image host returned HTTP ${lastStatus}.`
      : "Unable to fetch upstream image.",
  });
}
