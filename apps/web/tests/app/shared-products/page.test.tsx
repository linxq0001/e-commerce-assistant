import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const loadSharedProductPool = vi.hoisted(() => vi.fn());
vi.mock("@/lib/collection-service-client", () => ({ loadSharedProductPool }));

import SharedProductsPage from "../../../src/app/shared-products/page.js";

describe("shared products page", () => {
  test("loads the filtered shared product pool as a standalone page", async () => {
    loadSharedProductPool.mockResolvedValue({ available: true, products: [], hasNextPage: false });

    const html = renderToStaticMarkup(await SharedProductsPage({
      searchParams: Promise.resolve({ platform: "1688", archived: "false" }),
    }));

    expect(loadSharedProductPool).toHaveBeenCalledWith({ platform: "1688", archived: "false", offset: 0 });
    expect(html).toContain("独立共享商品池");
  });
});
