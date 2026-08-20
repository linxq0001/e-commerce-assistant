import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { CollectionWorkspace } from "../../src/components/collection-workspace.js";

describe("collection workspace", () => {
  test("keeps connection, task, and shared pool actions in one sourcing workspace", () => {
    const html = renderToStaticMarkup(
      <CollectionWorkspace
        connections={[
          { platform: "1688", status: "connected", lastVerifiedAt: "2026-08-20T10:00:00.000Z" },
          { platform: "shein", status: "needs_login", lastVerifiedAt: null },
          { platform: "aliexpress", status: "not_connected", lastVerifiedAt: null },
        ]}
        batches={[
          {
            batchId: "batch-1",
            kind: "details",
            status: "completed_with_errors",
            discoveredCount: 2,
            capped: false,
            counts: { succeeded: 1, failed: 1, duplicate: 0, queued: 0, collecting: 0, needs_login: 0, interrupted: 0, cancelled: 0 },
            items: [
              { itemId: "item-1", platform: "1688", status: "succeeded", submittedUrl: "https://detail.1688.com/offer/1.html", errorDetail: null },
              { itemId: "item-2", platform: "1688", status: "failed", submittedUrl: "https://detail.1688.com/offer/2.html", errorDetail: "Main image missing" },
              { itemId: "item-3", platform: "1688", status: "queued", submittedUrl: "https://detail.1688.com/offer/3.html", errorDetail: null },
              { itemId: "item-4", platform: "1688", status: "needs_category", submittedUrl: "https://detail.1688.com/offer/4.html", errorDetail: null },
            ],
          },
        ]}
        products={[
          {
            sourceProductId: "product-1",
            activeSnapshotId: "snapshot-1",
            archived: false,
            source: { platform: "1688", productId: "1" },
            title: { language: "zh-CN", text: "合金项链" },
            standardCategoryId: "adult-fashion-jewelry.necklace",
            purchasePrice: { money: { amount: "12.00", currency: "CNY" } },
            skuCount: 3,
            media: { assetRef: "media/main.jpg", width: 1400, height: 1400 },
            qualityIssues: [{ code: "original_media_low_resolution", message: "Low resolution" }],
          },
        ]}
        duplicateHintCount={1}
        duplicateHints={[{
          hintId: "hint-1",
          sourceProductIds: ["product-1", "product-2"],
          evidence: [{ signal: "identical_original_media" }],
          decision: "pending",
        }]}
      />,
    );

    expect(html).toContain("授权来源轨道");
    expect(html).toContain("创建采集批次");
    expect(html).toContain("Main image missing");
    expect(html).toContain("共享商品池");
    expect(html).toContain("合金项链");
    expect(html).toContain("筛选商品池");
    expect(html).toContain("查看详情");
    expect(html).toContain("original_media_low_resolution");
    expect(html).toContain("取消");
    expect(html).toContain("确认");
    expect(html).toContain("重试");
    expect(html).toContain("恢复备份");
    expect(html).toContain("确认查看");
    expect(html).toContain("忽略");
    expect(html).toContain("1 组疑似重复");
    expect(html).not.toContain("collection-secret");
  });
});
