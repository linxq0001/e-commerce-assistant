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
});
