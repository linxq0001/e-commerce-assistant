import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

const { loadPublicationConsole } = vi.hoisted(() => ({
  loadPublicationConsole: vi.fn(),
}));
vi.mock("@/lib/publication-console-client", () => ({ loadPublicationConsole }));
vi.mock("next/navigation", () => ({ usePathname: () => "/publishing/history", useRouter: () => ({ refresh: () => undefined }) }));

import { ProductThumbnail } from "../../../src/components/publication-record.js";
import PublishingHistoryPage from "../../../src/app/publishing/history/page.js";
import {
  publicationHistoryRemovalFields,
  publicationHistoryRemovalRisks,
} from "../../../src/components/publication-history-delete.js";

beforeEach(() => {
  loadPublicationConsole.mockReset();
});

describe("publishing history page", () => {
  test.each([
    ["platform-draft-media/draft-1/photo.png", "manual-detail%3Aphoto"],
    ["ai-generated-media/draft-1/candidate-1", "ai-gen%3Acandidate-1"],
  ])("loads %s from the publishing draft", (imageResourceRef, resourceId) => {
    const html = renderToStaticMarkup(<ProductThumbnail record={{ ...record(), imageResourceRef }} />);
    expect(html).toContain(`/api/publishing/platform-drafts/draft-1/media/${resourceId}`);
  });

  test("filters by platform, store, product code and result and lists readable records", async () => {
    mockManagement({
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

    expect(loadPublicationConsole).toHaveBeenCalledWith({
      view: "records", range: "all",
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
    expect(html).toContain("按发布记录查看");
    expect(html).toContain("发布资格 · M59-82");
    expect(html).toContain("已发布，不可重复发布");
    expect(html).toContain("先同步状态");
    expect(html).toContain("可发起发布");
    expect(html).toContain("第 1 / 2 页，共 21 条");
    expect(html).toContain("每页显示");
    expect(html).toContain('name="limit"');
    expect(html).toContain(">1<");
    expect(html).toContain(">2<");
    expect(html).toContain('name="platform" value="shein-us-marketplace"');
    expect(html).toContain('name="productCode" value="M59-82"');
    expect(html).toContain("下一页");
    // 第一页没有上一页，只给出一个禁用的占位而不是链接。
    expect(html).toContain('aria-disabled="true"');
    // 列表要有商品图、可跳转来源平台和开始/结束 。
    expect(html).toContain("开始 / 结束");
    expect(html).toContain("来源 / 店铺");
    expect(html).toContain(">商品信息<");
    expect(html).toContain(">操作<");
    expect(html).toContain("main%2F01.jpg");
    expect(html).toContain('href="https://detail.1688.com/offer/123.html"');
    expect(html).toContain(">1688 ↗<");
    expect(html).toContain("开始 ");
    expect(html).toContain("结束 ");
    // 结果用色块区分，而不是和正文同一种灰。
    expect(html).toContain("bg-emerald-50 text-emerald-800");
    expect(html).toContain("bg-orange-50 text-orange-900");
  });

  test("hides deletion for records without a final result and explains why", async () => {
    mockManagement({
      available: true,
      stores: [],
    records: [
      record({ historyId: "published-1", result: "published", platformProductId: "SKC-1" }),
      record({
        historyId: "unknown-1", result: "result_unknown", platformProductId: null,
        openApi: true, deletable: false, submittedAt: null, lastSyncedAt: null, finishedAt: null,
      }),
      ],
      page: 1,
      pageSize: 20,
      total: 2,
      hasMore: false,
      eligibility: null,
    });

    const html = renderToStaticMarkup(await PublishingHistoryPage({ searchParams: Promise.resolve({ attemptId: "unknown-1" }) }));

    expect(html).not.toContain("删除历史");
    const unknown = html.split('id="task-unknown-1"')[1]!;
    expect(unknown).not.toContain("删除历史");
    expect(unknown).toContain("查询审核");
    expect(unknown).toContain("先同步，勿重复提交");
    expect(unknown).toContain('aria-expanded="true"');
    expect(unknown).toMatch(/发布详情.*系统每15分钟.*删除本次发布记录/s);
    expect(html).not.toContain("解除发布限制");
    // 没有提交和同步时间时不再重复“尚未提交 · 尚未同步”，只留一个占位。
    expect(html).toContain("—");
    expect(html).not.toContain("尚未提交");
    expect(html).not.toContain("尚未同步");
  });

  test("keeps listing and review actions visible with progress and reasons in details", async () => {
    mockManagement({
      available: true, stores: [], total: 2, page: 1, hasMore: false,
      records: [
        record({ historyId: "ready", firstListing: {
          stage: "ready_to_list", canList: true, planQuoteCents: 1599, quoteCents: null, reason: null, spu: null,
        } }),
        record({ historyId: "rejected", result: "rejected", failureReason: "尺码不符", openApi: true }),
      ],
    });
    const html = renderToStaticMarkup(await PublishingHistoryPage({ searchParams: Promise.resolve({ attemptId: "rejected" }) }));
    expect(html).toContain('data-action="first-listing-list"');
    expect(html).not.toContain('action="/api/publishing/publication-attempts/ready/first-listing"');
    expect(html).toMatch(/待人工上架.*>上架</s);
    expect(html).toMatch(/bg-red-50.*尺码不符.*查询审核.*发布详情.*失败原因.*尺码不符/s);
  });

  test("shows the recorded failure reason on failed records", async () => {
    mockManagement({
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

    const html = renderToStaticMarkup(await PublishingHistoryPage({ searchParams: Promise.resolve({ attemptId: "failed-1" }) }));

    expect(html).toContain("失败原因");
    expect(html).toContain("平台拒绝了缺少尺码图的商品。");
    expect(html).toContain("第 1 / 1 页，共 1 条");
    expect(html).toContain("每页显示");
  });

  test("forwards limit query param to loadPublicationConsole", async () => {
    mockManagement({
      available: true,
      stores: [],
      records: [record({ historyId: "h-1" })],
      page: 1,
      pageSize: 50,
      total: 1,
      hasMore: false,
    });

    const html = renderToStaticMarkup(await PublishingHistoryPage({
      searchParams: Promise.resolve({ limit: "50", platform: "shein-us-marketplace" }),
    }));

    expect(loadPublicationConsole).toHaveBeenCalledWith({
      view: "records",
      range: "all",
      limit: "50",
      platform: "shein-us-marketplace",
    });
    expect(html).toContain('name="limit" value="50"');
    expect(html).toContain("第 1 / 1 页，共 1 条");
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

function record(
  overrides: Record<string, unknown> & {
    firstListing?: {
      stage: string;
      planQuoteCents: number;
      quoteCents: number | null;
      canList: boolean;
      reason: string | null;
      spu: string | null;
    };
  } = {},
) {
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

function mockManagement(data: { records: ReturnType<typeof record>[]; [key: string]: unknown }) {
  loadPublicationConsole.mockResolvedValue({
    ...data,
    tasks: data.records.map(history => ({
      ...history, history, status: history.result, attemptId: history.historyId,
      group: ["failed", "rejected"].includes(history.result) ? "failed" : "running",
      listingStage: history.firstListing?.stage, listingPlanQuoteCents: history.firstListing?.planQuoteCents,
      actions: [], events: [], steps: [], draftId: "draft", revisionId: "revision",
    })),
  });
}
