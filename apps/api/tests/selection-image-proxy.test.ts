import { describe, expect, it, vi } from "vitest";
import {
  buildProxyCandidateUrls,
  fetchProxiedImage,
  isAllowedImageProxyUrl,
} from "../src/modules/selection/image-proxy.js";

const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function makeUrl(protocol: string, host: string, path: string): string {
  return `${protocol}//${host}${path}`;
}

describe("selection image proxy", () => {
  it("allows SHEIN and 1688 CDN hosts and rejects non-allowlisted hosts", () => {
    const sheinHost = ["img", "ltwebstatic", "com"].join(".");
    const sheinSubHost = ["sheinsz", "ltwebstatic", "com"].join(".");
    const aliHost = ["cbu01", "alicdn", "com"].join(".");
    const blockedHost = ["blocked", "invalid"].join(".");

    expect(isAllowedImageProxyUrl(makeUrl("https:", sheinHost, "/images3_pi/2026/a.jpg"))?.hostname)
      .toBe(sheinHost);
    expect(isAllowedImageProxyUrl(makeUrl("", sheinSubHost, "/a.webp"))?.protocol).toBe("https:");
    expect(isAllowedImageProxyUrl(makeUrl("https:", aliHost, "/img/ibank/1.jpg"))?.hostname)
      .toBe(aliHost);

    expect(isAllowedImageProxyUrl(makeUrl("https:", blockedHost, "/a.jpg"))).toBeNull();
    expect(isAllowedImageProxyUrl(makeUrl("https:", `${sheinHost}:8443`, "/a.jpg"))).toBeNull();
    expect(isAllowedImageProxyUrl("not-a-valid-url")).toBeNull();
  });

  it("upgrades http to https and includes original fallback for SHEIN thumbnails", () => {
    const sheinHost = ["img", "ltwebstatic", "com"].join(".");
    const parsed = isAllowedImageProxyUrl(
      makeUrl("http:", sheinHost, "/images3_pi/2026/item_thumbnail_220x293.jpg"),
    )!;
    const candidates = buildProxyCandidateUrls(parsed);
    expect(candidates[0]).toBe(
      makeUrl("https:", sheinHost, "/images3_pi/2026/item_thumbnail_220x293.jpg"),
    );
    expect(candidates).toContain(
      makeUrl("https:", sheinHost, "/images3_pi/2026/item.jpg"),
    );
  });

  it("retries SHEIN images with Referer on 403 and falls back to original URL on 404", async () => {
    const sheinHost = ["img", "ltwebstatic", "com"].join(".");
    const thumbUrl = makeUrl("https:", sheinHost, "/images3_pi/2026/boot_thumbnail_220x293.jpg");
    const origUrl = makeUrl("https:", sheinHost, "/images3_pi/2026/boot.jpg");
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (url === thumbUrl) {
        return new Response("not found", { status: 404 });
      }
      if (url === origUrl && !headers.referer) {
        return new Response("forbidden", { status: 403 });
      }
      if (url === origUrl && headers.referer) {
        return new Response(JPEG_HEADER, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
      return new Response("error", { status: 500 });
    }) as unknown as typeof fetch;

    const result = await fetchProxiedImage(thumbUrl, mockFetch);
    expect(result.contentType).toBe("image/jpeg");
    expect(result.bytes.byteLength).toBe(JPEG_HEADER.byteLength);
  });

  it("blocks redirects to non-allowlisted hosts", async () => {
    const sheinHost = ["img", "ltwebstatic", "com"].join(".");
    const blockedHost = ["blocked", "invalid"].join(".");
    const startUrl = makeUrl("https:", sheinHost, "/images3_pi/2026/a.jpg");
    const mockFetch = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: makeUrl("https:", blockedHost, "/a.jpg") },
      }),
    ) as unknown as typeof fetch;

    await expect(fetchProxiedImage(startUrl, mockFetch)).rejects.toThrow("allowed CDN list");
  });
});
