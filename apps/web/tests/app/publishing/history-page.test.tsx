import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

const { loadPublicationHistory } = vi.hoisted(() => ({
  loadPublicationHistory: vi.fn(),
}));
vi.mock("@/lib/publication-console-client", () => ({ loadPublicationHistory }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

import PublishingHistoryPage from "../../../src/app/publishing/history/page.js";
import {
  publicationHistoryRemovalFields,
  publicationHistoryRemovalRisks,
} from "../../../src/components/publication-history-delete.js";

beforeEach(() => {
  loadPublicationHistory.mockReset();
});

describe("publishing history page", () => {
  test("filters by platform, store, product code and result and lists readable records", async () => {
    loadPublicationHistory.mockResolvedValue({
      available: true,
      stores: [{ storeId: "store-1", name: "广州女鞋旗舰店", platform: "shein-us-marketplace", connectionStatus: "connected" }],
      records: [
        record({
          historyId: "published-1",
          result: "published",
          platformProductId: "SKC-1",
          sourcePlatform: "1688",
          sourceUrl: "https://detail.1688.com/offer/123.html",
          imageResourceRef: "main/01.jpg",
        }),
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
    // 列表要有商品图、可跳转来源平台和开始/结束时间。
    expect(html).toContain("开始 / 结束");
    expect(html).toContain("平台 / 结果");
    expect(html).toContain(">商品<");
    expect(html).toContain(">操作<");
    expect(html).toContain("main%2F01.jpg");
    expect(html).toContain('href="https://detail.1688.com/offer/123.html"');
    expect(html).toContain(">1688<");
    expect(html).toContain("开始时间");
    expect(html).toContain("结束时间");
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
        deletable: false, submittedAt: null, lastSyncedAt: null, finishedAt: null,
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

  test("shows the recorded failure reason on failed records", async () => {
    loadPublicationHistory.mockResolvedValue({
      available: true,
      stores: [],
      records: [record({
        historyId: "failed-1",
        result: "failed",
        failureReason: "平台拒绝了缺少尺码图的商品。",
      })],
      page: 1,
      pageSize: 20,
      total: 1,
      hasMore: false,
      eligibility: null,
    });

    const html = renderToStaticMarkup(await PublishingHistoryPage());

    expect(html).toContain("失败原因");
    expect(html).toContain("平台拒绝了缺少尺码图的商品。");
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
    sourceProductId: "collected-product-1",
    imageResourceRef: null,
    sourcePlatform: null,
    sourceUrl: null,
    productCode: "M59-82",
    title: "Classic necklace",
    platform: "shein-us-marketplace",
    storeId: "store-1",
    storeName: "广州女鞋旗舰店",
    result: "published",
    failureReason: null,
    platformProductId: "SKC-1",
    startedAt: "2026-09-16T01:00:00.000Z",
    finishedAt: "2026-09-16T03:00:00.000Z",
    submittedAt: "2026-09-16T02:00:00.000Z",
    lastSyncedAt: "2026-09-16T03:00:00.000Z",
    createdAt: "2026-09-16T01:00:00.000Z",
    deletable: true,
    ...overrides,
  };
}
