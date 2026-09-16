import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

const { loadPublicationHistory, loadPublishingWorkspace } = vi.hoisted(() => ({
  loadPublicationHistory: vi.fn(),
  loadPublishingWorkspace: vi.fn(),
}));
vi.mock("@/lib/publication-console-client", () => ({ loadPublicationHistory }));
vi.mock("@/lib/publishing-service-client", () => ({ loadPublishingWorkspace }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

import PublishingHistoryPage from "../../../src/app/publishing/history/page.js";
import {
  publicationHistoryRemovalFields,
  publicationHistoryRemovalRisks,
} from "../../../src/components/publication-history-delete.js";

beforeEach(() => {
  loadPublicationHistory.mockReset();
  loadPublishingWorkspace.mockReset();
  loadPublishingWorkspace.mockResolvedValue({ operations: [] });
});

describe("publishing history page", () => {
  test("filters by platform, store, product code and result and lists readable records", async () => {
    loadPublicationHistory.mockResolvedValue({
      available: true,
      stores: [{ storeId: "store-1", name: "广州女鞋旗舰店", platform: "shein-us-marketplace", connectionStatus: "connected" }],
      records: [
        record({ historyId: "published-1", result: "published", platformProductId: "SKC-1" }),
        record({ historyId: "processing-1", result: "platform_processing", platformProductId: null }),
      ],
      page: 1,
      pageSize: 20,
      total: 21,
      hasMore: true,
      eligibility: {
        productCode: "M59-82",
        platform: "shein-us-marketplace",
        items: [
          {
            storeId: "store-1", storeName: "广州女鞋旗舰店", state: "already_published",
            code: "history_published", reason: "This product code is already published in this store.",
            historyId: "published-1",
          },
          {
            storeId: "store-2", storeName: "广州女装店", state: "sync_required",
            code: "publication_result_unknown", reason: "The previous submission has no confirmed platform result yet.",
            historyId: null,
          },
          {
            storeId: "store-3", storeName: "深圳女鞋店", state: "available",
            code: "publication_available", reason: "No local history or active task blocks a new publication.",
            historyId: null,
          },
        ],
      },
    });

    const html = renderToStaticMarkup(await PublishingHistoryPage({
      searchParams: Promise.resolve({ platform: "shein-us-marketplace", productCode: "M59-82" }),
    }));

    expect(loadPublicationHistory).toHaveBeenCalledWith({
      platform: "shein-us-marketplace",
      productCode: "M59-82",
    });
    expect(html).toContain('name="platform"');
    expect(html).toContain('name="storeId"');
    expect(html).toContain('name="productCode"');
    expect(html).toContain('name="result"');
    // 选择平台后只列出该平台的店铺。
    expect(html).toContain("广州女鞋旗舰店");
    expect(html).toContain("已发布");
    expect(html).toContain("平台处理中");
    expect(html).toContain("SKC-1");
    expect(html).toContain("发布资格 · M59-82");
    expect(html).toContain("已发布，不可重复发布");
    expect(html).toContain("先同步状态");
    expect(html).toContain("可发起发布");
    expect(html).toContain("共 21 条");
    expect(html).toContain("下一页");
    // 第一页没有上一页，只给出一个禁用的占位而不是链接。
    expect(html).toContain('aria-disabled="true"');
    // 列表要有列刻度，扫读时才落得下眼。
    expect(html).toContain("提交 / 同步");
    expect(html).toContain(">结果<");
    expect(html).toContain(">商品<");
    expect(html).toContain(">操作<");
    // 结果用色块区分，而不是和正文同一种灰。
    expect(html).toContain("bg-[#c24b61] text-white");
    expect(html).toContain("bg-[#efd6d5] text-[#7b283a]");
  });

  test("disables deletion for records without a final result and explains why", async () => {
    loadPublicationHistory.mockResolvedValue({
      available: true,
      stores: [],
    records: [
      record({ historyId: "published-1", result: "published", platformProductId: "SKC-1" }),
      record({
        historyId: "unknown-1", result: "result_unknown", platformProductId: null,
        deletable: false, submittedAt: null, lastSyncedAt: null,
      }),
      ],
      page: 1,
      pageSize: 20,
      total: 2,
      hasMore: false,
      eligibility: null,
    });

    const html = renderToStaticMarkup(await PublishingHistoryPage());

    expect(html).toContain("删除历史");
    expect(html).toContain("不可删除");
    expect(html).toContain("先同步平台状态或先在调度台结束任务");
    // 没有提交和同步时间时不再重复“尚未提交 · 尚未同步”，只留一个占位。
    expect(html).toContain("—");
    expect(html).not.toContain("尚未提交");
    expect(html).not.toContain("尚未同步");
  });
});

describe("publication history removal confirmation", () => {
  test("names the record and states the platform risk before deleting", () => {
    expect(publicationHistoryRemovalFields({
      platformLabel: "SHEIN US",
      storeName: "广州女鞋旗舰店",
      productCode: "M59-82",
      platformProductId: "SKC-1",
    })).toEqual([
      { label: "平台", value: "SHEIN US" },
      { label: "店铺", value: "广州女鞋旗舰店" },
      { label: "货号", value: "M59-82" },
      { label: "平台商品 ID", value: "SKC-1" },
    ]);
    expect(publicationHistoryRemovalRisks.join("\n"))
      .toContain("不会删除、下架或修改目标平台上的商品");
    expect(publicationHistoryRemovalRisks.join("\n"))
      .toContain("可能在平台产生重复商品");
  });
});

function record(overrides: Record<string, unknown> = {}) {
  return {
    historyId: "history-1",
    productCode: "M59-82",
    title: "Classic necklace",
    platform: "shein-us-marketplace",
    storeId: "store-1",
    storeName: "广州女鞋旗舰店",
    result: "published",
    platformProductId: "SKC-1",
    submittedAt: "2026-09-16T02:00:00.000Z",
    lastSyncedAt: "2026-09-16T03:00:00.000Z",
    createdAt: "2026-09-16T01:00:00.000Z",
    deletable: true,
    ...overrides,
  };
}
