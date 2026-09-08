import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";
import PublishingPage from "../../../src/app/publishing/page.js";
import { PublishingWorkspace } from "../../../src/components/publishing-workspace.js";
import { StoreManagementWorkspace } from "../../../src/components/store-management-workspace.js";

const originalPublishingServiceUrl = process.env.PUBLISHING_SERVICE_URL;

afterEach(() => {
  if (originalPublishingServiceUrl === undefined) delete process.env.PUBLISHING_SERVICE_URL;
  else process.env.PUBLISHING_SERVICE_URL = originalPublishingServiceUrl;
});

describe("publishing page", () => {
  test("degrades only the publishing workspace when its service is offline", async () => {
    process.env.PUBLISHING_SERVICE_URL = "http://127.0.0.1:1";

    const html = renderToStaticMarkup(await PublishingPage());

    expect(html).toContain("发布工作区暂不可用");
    expect(html).toContain('href="/collection"');
    expect(html).not.toContain("publishing-secret");
  });

  test("renders draft editing, optional AI actions, and operation filters", () => {
    const html = renderToStaticMarkup(<PublishingWorkspace data={{
      available: true,
      products: [],
      platformProducts: [],
      stores: [],
      placementTasks: [],
      drafts: [{
        draftId: "draft-1", storeId: "store-1", sourceProductId: "product-1",
        categoryId: "necklaces", status: "needs_input", version: 1,
        content: {
          title: { value: "", source: "collected_product" },
          description: { value: "", source: "collected_product" },
          dynamicFields: { brand: { value: "no-brand", source: "platform_rule" } },
        },
        dynamicFieldRules: { brand: { required: true, options: ["no-brand"] } },
        ruleChanges: null,
        suggestions: [{ suggestionId: "suggestion-1", suggestion: { title: "Suggested title" } }],
        revisions: [{
          version: 1, contentHash: "abc123", ruleVersionId: "rule-1",
          createdAt: "2026-08-20T00:00:00.000Z",
          content: { title: { value: "" }, description: { value: "" } },
        }],
      }],
      attempts: [],
      operations: [{
        operationId: "operation-1", service: "publishing", action: "draft_revision_saved",
        result: "succeeded", targetType: "draft", targetId: "draft-1", details: {},
        occurredAt: "2026-08-20T00:00:00.000Z",
      }],
    }} />);

    expect(html).toContain("编辑草稿");
    expect(html).toContain("打开平台商品池");
    expect(html).toContain('href="/publishing/platform-products"');
    expect(html).toContain("店铺管理");
    expect(html).not.toContain('href="/stores"');
    expect(html).toContain("生成 AI 英文建议");
    expect(html).toContain("接受建议");
    expect(html).toContain('name="service"');
    expect(html).toContain('name="result"');
    expect(html).toContain('href="#draft-draft-1"');
  });

  test("keeps store creation and connection controls on the dedicated management page", () => {
    const html = renderToStaticMarkup(<StoreManagementWorkspace data={{
      available: true,
      stores: [{
        storeId: "store-1", name: "女鞋-001", platform: "shein-us-marketplace",
        platformStoreId: "GS1466983", connectionStatus: "connected", createdAt: "2026-08-29T00:00:00.000Z",
      }],
    }} />);

    expect(html).toContain("创建新 SHEIN 店铺");
    expect(html).toContain("创建并连接 SHEIN 店铺");
    expect(html).toContain("重新验证");
    expect(html).toContain("删除店铺");
    expect(html).toContain("returnTo=/stores");
  });
});
