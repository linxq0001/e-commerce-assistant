import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

import {
  BatchMatrix,
  PlatformDraftBatchDialog,
  batchPublishLimits,
  parseBatchPublishResponse,
  type BatchDraft,
} from "../../src/components/platform-draft-batch-dialog.js";
import { PlatformDraftCopyActions } from "../../src/components/platform-draft-copy-actions.js";
import { publicationFailureLabel } from "../../src/components/publishing-ui-labels.js";

const stores = [
  { storeId: "store-a", name: "女鞋-001", platform: "shein-us-marketplace", connectionStatus: "connected" },
  { storeId: "store-b", name: "女鞋-002", platform: "shein-us-marketplace", connectionStatus: "needs_login" },
];

const drafts: BatchDraft[] = [
  {
    draftId: "draft-1", revisionId: "revision-1", productCode: "M59-82",
    title: "Women loafers", status: "ready", validationIssues: [],
  },
  {
    draftId: "draft-2", revisionId: "revision-2", productCode: "M59-83",
    title: "Women sandals", status: "needs_input", validationIssues: ["description:required"],
  },
];

describe("batch publishing dialog", () => {
  test("reviews the selected drafts and only preselects connected stores", () => {
    const html = renderToStaticMarkup(<PlatformDraftBatchDialog
      platform="shein-us-marketplace"
      drafts={drafts}
      stores={stores}
      onClose={() => undefined}
    />);

    expect(html).toContain("批量发布");
    expect(html).toContain("已选 2 件商品");
    // 不默认勾选店铺：组合必须先由运营人员自己选出来。
    expect(html).toContain("将产生 0 个“商品 × 店铺”组合");
    expect(html).toContain("· 0 家店铺 ·");
    expect(html).toContain("M59-82");
    expect(html).toContain("待完善：英文描述为必填项");
    expect(html).toContain("移除");
    expect(html).toContain("全选可用店铺");
    expect(html).toContain("女鞋-002");
    expect(html).toContain("店铺未连接");
    expect(html).toContain('href="/stores"');
    // 上限同时展示给运营人员，服务端再校验一次。
    expect(html).toContain(String(batchPublishLimits.maxDrafts));
    expect(html).toContain(String(batchPublishLimits.maxCombinations));
    expect(html).toContain("预检不会创建任务，也不会立即上架");
    expect(html).toContain("批量预检");
    // 预检之前没有“确认批量发布”，避免预检被当成发布授权。
    expect(html).not.toContain("确认批量发布");
  });

  test("shows one cell per draft and store with a readable reason and a way out", () => {
    const html = renderToStaticMarkup(<BatchMatrix
      drafts={drafts}
      stores={stores}
      results={[
        { draftId: "draft-1", revisionId: "revision-1", storeId: "store-a", ok: true, issues: [] },
        {
          draftId: "draft-1", revisionId: "revision-1", storeId: "store-b", ok: false, issues: [],
          code: "store_connection_required",
        },
        {
          draftId: "draft-2", revisionId: "revision-2", storeId: "store-a", ok: false,
          issues: ["description:required"], code: "draft_not_ready",
        },
        {
          draftId: "draft-2", revisionId: "revision-2", storeId: "store-b", ok: false,
          issues: ["copy:ai-pending"], code: "draft_not_ready",
        },
      ]}
    />);

    expect(html).toContain("批量预检结果");
    expect(html).toContain("可发布");
    expect(html).toContain("店铺登录态已失效");
    expect(html).toContain("英文描述为必填项");
    // 待确认的 AI 文案同样是阻断项，界面要说清这是文案问题。
    expect(html).toContain("AI 文案待确认，确认或改写后才能发布");
    expect(html).toContain("/publishing/drafts/draft-2");
    expect(html).toContain('href="/stores"');
  });

  test("claims a task started only when the server returned a publication attempt", () => {
    const preflight = renderToStaticMarkup(<BatchMatrix
      drafts={[drafts[0]!]}
      stores={[stores[0]!]}
      results={[
        { draftId: "draft-1", revisionId: "revision-1", storeId: "store-a", ok: true, issues: [] },
      ]}
    />);
    // 预检通过只说明可以发布：这一刻还没有发布尝试。
    expect(preflight).toContain("可发布");
    expect(preflight).not.toContain("已启动");

    const published = renderToStaticMarkup(<BatchMatrix
      drafts={[drafts[0]!]}
      stores={[stores[0]!]}
      stage="done"
      results={[{
        draftId: "draft-1", revisionId: "revision-1", storeId: "store-a",
        ok: true, issues: [], attemptId: "attempt-1",
      }]}
    />);
    expect(published).toContain("已启动");
    expect(published).toContain("attempt-1");
    expect(published).toContain('href="/publishing"');
  });

  test("treats cloud 202 queued batch publish response as queued instead of store check failure", () => {
    expect(parseBatchPublishResponse(true, {
      queued: true,
      jobId: "job-1",
      status: "queued",
    })).toEqual({
      kind: "queued",
      jobId: "job-1",
    });

    expect(parseBatchPublishResponse(true, {
      items: [{ draftId: "draft-1", revisionId: "revision-1", storeId: "store-a", ok: true, issues: [], attemptId: "att-1" }],
      summary: { started: 1, blocked: 0, total: 1 },
    })).toEqual({
      kind: "done",
      items: [{ draftId: "draft-1", revisionId: "revision-1", storeId: "store-a", ok: true, issues: [], attemptId: "att-1" }],
      summary: { started: 1, blocked: 0, total: 1 },
    });

    expect(parseBatchPublishResponse(false, { code: "store_quota_insufficient" })).toEqual({
      kind: "error",
      message: "店铺剩余可发布 SKC 额度不足，不可发布。",
    });
  });
});

describe("draft copy states", () => {
  test("names generation states without blocking the operator", () => {
    const generating = renderToStaticMarkup(<PlatformDraftCopyActions
      draftId="draft-1" generation={{ status: "queued" }} hasAiCopy={false}
    />);
    expect(generating).toContain("文案生成中");
    expect(generating).not.toContain("确认 AI 文案");

    const failed = renderToStaticMarkup(<PlatformDraftCopyActions
      draftId="draft-1" generation={{ status: "failed", reason: "provider_unauthorized" }} hasAiCopy={false}
    />);
    expect(failed).toContain("文案生成失败");
    expect(failed).toContain("草稿仍可人工填写");
    expect(failed).toContain("重新生成标题和描述");
  });

  test("asks for confirmation only when AI copy is actually in the draft", () => {
    const pending = renderToStaticMarkup(<PlatformDraftCopyActions
      draftId="draft-1" generation={{ status: "pending_confirmation" }} hasAiCopy
    />);
    expect(pending).toContain("AI 文案待确认");
    expect(pending).toContain("确认或自己改写后才能发布");
    expect(pending).toContain("确认 AI 文案");

    const emptyWithAction = renderToStaticMarkup(<PlatformDraftCopyActions
      draftId="draft-1" generation={undefined} hasAiCopy={false} allowGenerateWhenEmpty
    />);
    expect(emptyWithAction).toContain("生成英文标题和描述");

    const compactInline = renderToStaticMarkup(<PlatformDraftCopyActions
      draftId="draft-1" generation={{ status: "pending_confirmation" }} hasAiCopy compact
    />);
    expect(compactInline).toContain("AI 文案待确认");
    expect(compactInline).toContain("确认 AI 文案");
    expect(compactInline).toContain("inline-flex");

    const stale = renderToStaticMarkup(<PlatformDraftCopyActions
      draftId="draft-1" generation={{ status: "stale" }} hasAiCopy={false}
    />);
    expect(stale).toContain("没有覆盖当前内容");
    expect(stale).not.toContain("确认 AI 文案");
  });

  test("preserves exact SKC quota shortfall detail in failure labels", () => {
    expect(
      publicationFailureLabel("store_quota_insufficient", "店铺剩余 SKC 可发布额度不足，不可发布（需要 3，剩余 1）。"),
    ).toBe("店铺剩余 SKC 可发布额度不足，不可发布（需要 3，剩余 1）。");
  });
});
