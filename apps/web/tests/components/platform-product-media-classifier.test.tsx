import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { PlatformProductMediaClassifier } from "../../src/components/platform-product-media-classifier.js";

describe("platform product media classifier", () => {
  test("groups path-mapped and unassigned main or detail images without moving their resource references", () => {
    const html = renderToStaticMarkup(<PlatformProductMediaClassifier
      platformProduct={{
        platformProductId: "platform-product-1",
        content: {
          title: { value: "Shoe" },
          description: { value: "Description" },
          skus: [{ sourceSkuId: "red-36", name: "", enabled: true }],
          media: [{
            sourceAssetRef: "skc/red/images/sku.jpg",
            skcId: "red",
            mappingSource: "path",
          }],
        },
      }}
      images={[
        { resourceId: "detail-1", resourceRef: "skc/unassigned/images/detail.jpg", role: "detail", skcId: null },
        { resourceId: "main-1", resourceRef: "skc/red/images/main.jpg", role: "main", skcId: null },
      ]}
      variants={{ axes: [{ code: "color", name: "颜色", values: [{ valueId: "red", label: "红色" }, { valueId: "black", label: "黑色" }] }] }}
      returnPath="/collection/products/source-product-1?platformProductId=platform-product-1"
    />);

    expect(html).toContain("按 SKC 分类主图和详情图");
    expect(html).toContain("已按路径归入 SKC");
    expect(html).toContain("待分类 / 通用");
    expect(html).not.toContain('name="mediaAssignmentSourceAssetRef"');
    expect(html).not.toContain('name="mediaAssignmentSkcId"');
    expect(html).toContain("保存图片分类");
  });
});
