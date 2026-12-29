import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { PublicationProgress } from "../../src/components/publication-progress.js";
import { PublicationResultBanner } from "../../src/components/platform-product-pool.js";
import { StorePublishQuotaBar } from "../../src/components/store-publish-quota-bar.js";
import { formatQuotaUpdatedAt } from "../../src/components/store-publish-quotas.js";
import type { PublicationTaskSummary } from "../../src/lib/publication-console-client.js";

function makeTask(overrides: Partial<PublicationTaskSummary> = {}): PublicationTaskSummary {
  return {
    attemptId: "att-1",
    draftId: "draft-1",
    revisionId: "rev-1",
    storeId: "store-1",
    productCode: "SKU-1",
    title: "Test Shoe",
    platform: "shein-us-marketplace",
    storeName: "女鞋-001",
    status: "platform_processing",
    controlState: "active",
    executionState: null,
    group: "running",
    currentStep: "status_sync",
    nextStep: null,
    platformReason: null,
    createdAt: "2026-12-19T10:00:00.000Z",
    updatedAt: "2026-12-19T10:01:00.000Z",
    actions: ["pause"],
    authorizationChallenge: null,
    steps: [
      { step: "editor_binding", status: "completed", completedAt: "2026-12-19T10:00:01.000Z" },
      { step: "basic_information", status: "completed", completedAt: "2026-12-19T10:00:02.000Z" },
      { step: "attributes", status: "completed", completedAt: "2026-12-19T10:00:03.000Z" },
      { step: "variants", status: "completed", completedAt: "2026-12-19T10:00:04.000Z" },
      { step: "sales_package_data", status: "completed", completedAt: "2026-12-19T10:00:05.000Z" },
      { step: "media_upload", status: "completed", completedAt: "2026-12-19T10:00:06.000Z" },
      { step: "sku_verification", status: "completed", completedAt: "2026-12-19T10:00:07.000Z" },
      { step: "automatic_submission", status: "completed", completedAt: "2026-12-19T10:00:08.000Z" },
      { step: "status_sync", status: "current", completedAt: null },
    ],
    events: [],
    ...overrides,
  };
}

describe("decoupled publication progress and quota refresh UI", () => {
  test("reaches 100% submission and separates async awaiting_quote stage instead of stalling at 55%", () => {
    const html = renderToStaticMarkup(
      <PublicationProgress
        task={makeTask({ listingStage: "awaiting_quote" })}
        detail
      />,
    );
    expect(html).toContain('aria-valuenow="100"');
    expect(html).not.toContain("55%");
    expect(html).toContain("已提交 · 后台等待平台返回议价单 (1/10)");
  });

  test("shows decoupled completion banner when all selected stores enter platform pricing/review", () => {
    const html = renderToStaticMarkup(
      <PublicationResultBanner succeeded={7} attemptId="att-1" allSubmitted />,
    );
    expect(html).toContain("已全部提交至 SHEIN 平台，正在后台自动跟进核价与上架");
    expect(html).toContain("/publishing?attemptId=att-1");
  });

  test("renders manual quota refresh button and last updated timestamp", () => {
    const iso = "2026-12-19T10:15:00.000Z";
    const formatted = formatQuotaUpdatedAt(iso);
    const html = renderToStaticMarkup(
      <StorePublishQuotaBar
        visible
        lastUpdatedAt={iso}
        refreshing={false}
        loading={false}
        onRefresh={() => undefined}
      />,
    );
    expect(formatted).toBeTruthy();
    expect(html).toContain(`更新于 ${formatted}`);
    expect(html).toContain("刷新额度");
  });
});
