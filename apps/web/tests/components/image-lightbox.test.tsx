import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  ImageLightbox,
  isImageAssetLink,
  isLightboxEligibleImage,
} from "../../src/components/image-lightbox.js";

function mockImg(options: {
  src?: string;
  currentSrc?: string;
  complete?: boolean;
  naturalWidth?: number;
  hidden?: boolean;
  ancestors?: Record<string, { href?: string } | null>;
} = {}): HTMLImageElement {
  const ancestors = options.ancestors ?? {};
  return {
    currentSrc: options.currentSrc ?? options.src ?? "",
    complete: options.complete ?? true,
    naturalWidth: options.naturalWidth ?? 800,
    hidden: options.hidden ?? false,
    getAttribute: (name: string) => (name === "src" ? (options.src ?? null) : null),
    closest: (selector: string) => {
      if (selector in ancestors) {
        const entry = ancestors[selector];
        if (!entry) return null;
        return {
          getAttribute: (name: string) => (name === "href" ? (entry.href ?? null) : null),
        };
      }
      return null;
    },
  } as unknown as HTMLImageElement;
}

describe("ImageLightbox", () => {
  test("renders the native dialog mount point without errors", () => {
    const html = renderToStaticMarkup(<ImageLightbox />);
    expect(html).toContain("<dialog");
    expect(html).toContain('data-lightbox-root="true"');
    expect(html).toContain('aria-label="图片放大预览"');
  });

  test("recognizes image asset links vs page navigation links", () => {
    expect(isImageAssetLink("/api/collection/shared-products/p1/assets?ref=a.jpg")).toBe(true);
    expect(isImageAssetLink("/api/publishing/platform-drafts/d1/generated-media?slot=square")).toBe(true);
    expect(isImageAssetLink("/api/publishing/platform-drafts/d1/ai-images/c1")).toBe(true);
    expect(isImageAssetLink("https://cdn.example.com/shoe.webp?v=1")).toBe(true);
    expect(isImageAssetLink("/publishing/drafts/draft-1")).toBe(false);
    expect(isImageAssetLink("/collection/products/source-1")).toBe(false);
  });

  test("checks image eligibility without interfering with controls or page links", () => {
    expect(isLightboxEligibleImage(mockImg({ src: "/api/collection/shared-products/p1/assets?ref=a.jpg" }))).toBe(true);
    expect(isLightboxEligibleImage(mockImg({
      src: "/api/collection/shared-products/p1/assets?ref=a.jpg",
      ancestors: { "a[href]": { href: "/api/collection/shared-products/p1/assets?ref=a.jpg" } },
    }))).toBe(true);

    expect(isLightboxEligibleImage(mockImg({
      src: "/api/collection/shared-products/p1/assets?ref=a.jpg",
      ancestors: { "a[href]": { href: "/publishing/drafts/d1" } },
    }))).toBe(false);

    expect(isLightboxEligibleImage(mockImg({
      src: "/api/publishing/platform-drafts/d1/generated-media?slot=swatch",
      ancestors: { label: {} },
    }))).toBe(false);

    expect(isLightboxEligibleImage(mockImg({
      src: "/a.jpg",
      ancestors: { button: {} },
    }))).toBe(false);

    expect(isLightboxEligibleImage(mockImg({
      src: "/a.jpg",
      ancestors: { "[data-lightbox-root]": {} },
    }))).toBe(false);

    expect(isLightboxEligibleImage(mockImg({
      src: "/a.jpg",
      ancestors: { "[data-no-lightbox]": {} },
    }))).toBe(false);

    expect(isLightboxEligibleImage(mockImg({ src: "/broken.jpg", naturalWidth: 0 }))).toBe(false);
    expect(isLightboxEligibleImage(mockImg({ src: "" }))).toBe(false);
  });
});
