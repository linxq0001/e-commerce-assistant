import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { OrderProductThumbnail } from "../../src/components/order-product-thumbnail.js";

describe("order product thumbnail", () => {
  test("keeps the fixed thumbnail size inside auto table layouts", () => {
    const html = renderToStaticMarkup(
      <OrderProductThumbnail
        image={{
          sourceProductId: "product-1",
          resourceRef: "skc/unassigned/images/a.jpg",
          alt: "商品图",
        }}
        selectionId="selection-1"
      />,
    );

    expect(html).toContain('alt="商品图"');
    expect(html).toContain("h-10 w-10 max-w-none");
  });
});
