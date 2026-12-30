import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
import { QueryProvider } from "../../src/components/providers/query-provider.js";
import { CollectionWorkspace } from "../../src/components/collection-workspace.js";

describe("collection workspace", () => {
  test("keeps collection operations separate from the standalone shared product pool", () => {
    const html = renderToStaticMarkup(
      <QueryProvider>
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
              ],
            },
          ]}
        />
      </QueryProvider>,
    );

    expect(html).toContain("授权来源轨道");
    expect(html).toContain("验证");
    expect(html).toContain("连接");
    expect(html).not.toContain('action="/api/collection/connections/');
    expect(html).toContain("创建采集批次");
    expect(html).toContain("打开独立共享商品池");
    expect(html).not.toContain("筛选商品池");
    expect(html).not.toContain("查看详情");
    expect(html).not.toContain("original_media_low_resolution");
    expect(html).toContain("商品采集工作台");
    expect(html).not.toContain("最近采集批次");
    expect(html).not.toContain("任务列表");
    expect(html).toContain("Main image missing");
    expect(html).toContain("失败");
    expect(html).toContain("重试");
    expect(html).not.toContain("/api/collection/backups");
    expect(html).not.toContain("collection-secret");
  });
});
