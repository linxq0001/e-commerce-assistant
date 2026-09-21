import { describe, expect, test } from "vitest";
import { describeCollectionProgress } from "../../src/components/collection-progress.js";

describe("collection progress", () => {
  test("describes list discovery before detail collection starts", () => {
    expect(describeCollectionProgress({
      batchId: "batch-list",
      kind: "list",
      status: "queued",
      discoveryStatus: "discovering",
      discoveredCount: 30,
      capped: false,
      counts: { queued: 0, collecting: 0, needs_login: 0, succeeded: 0, duplicate: 0, failed: 0, interrupted: 0, cancelled: 0 },
      items: [],
    })).toMatchObject({
      stage: "正在发现列表商品",
      detail: "已发现 30 件，最多收集 100 件。",
      active: true,
    });
  });

  test("shows the current detail stage and completed count", () => {
    expect(describeCollectionProgress({
      batchId: "batch-detail",
      kind: "details",
      status: "queued",
      discoveredCount: 3,
      capped: false,
      counts: { queued: 1, collecting: 1, needs_login: 0, succeeded: 1, duplicate: 0, failed: 0, interrupted: 0, cancelled: 0 },
      items: [],
    })).toMatchObject({
      stage: "正在采集商品详情",
      detail: "已处理 1/3 件，当前正在处理 1 件。",
      percent: 33,
      active: true,
    });
  });

  test("makes login and verification pauses explicit", () => {
    expect(describeCollectionProgress({
      batchId: "batch-login",
      kind: "details",
      status: "needs_login",
      discoveredCount: 2,
      capped: false,
      counts: { queued: 0, collecting: 0, needs_login: 2, succeeded: 0, duplicate: 0, failed: 0, interrupted: 0, cancelled: 0 },
      items: [],
    })).toMatchObject({
      stage: "等待登录或验证",
      active: true,
    });
  });

  test("shows an already collected task without presenting it as a new capture", () => {
    expect(describeCollectionProgress({
      batchId: "batch-duplicate",
      kind: "details",
      status: "succeeded",
      discoveredCount: 1,
      capped: false,
      counts: { queued: 0, collecting: 0, needs_login: 0, succeeded: 0, duplicate: 1, failed: 0, interrupted: 0, cancelled: 0 },
      items: [{
        itemId: "duplicate-item",
        platform: "1688",
        status: "duplicate",
        submittedUrl: "https://detail.1688.com/offer/1001.html",
        errorDetail: null,
      }],
    })).toMatchObject({
      stage: "已采集",
      percent: 100,
      active: false,
    });
  });
});
