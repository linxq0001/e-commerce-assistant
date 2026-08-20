import { describe, expect, test } from "vitest";
import { normalizeSourceUrl } from "../src/collection-url.js";

describe("source URL normalization", () => {
  test.each([
    ["https://qr.1688.com/s/abc123", "1688"],
    ["https://a.aliexpress.com/_mShortId", "aliexpress"],
    ["https://shein.top/short123", "shein"],
  ] as const)("accepts authorized short link %s for later redirect resolution", (url, platform) => {
    expect(normalizeSourceUrl(url, "detail")).toMatchObject({
      platform,
      kind: "detail",
      canonicalUrl: url,
    });
  });

  test("rejects keyword-search query parameters on list-shaped URLs", () => {
    expect(normalizeSourceUrl(
      "https://us.shein.com/Women-Jewelry-c-3634.html?keyword=necklace",
      "list",
    )).toBeUndefined();
    expect(normalizeSourceUrl(
      "https://shop.1688.com/page/offerlist.htm?keywords=necklace",
      "list",
    )).toBeUndefined();
  });
});
