import { describe, expect, test } from "vitest";
import type { JobRecord, MarketingExecuteDiscountJobPayload } from "@commerce/contracts";
import { CliZiniaoBridge } from "../src/browser/ziniao-client.js";
import { FatalJobError } from "../src/errors.js";
import { KeyedMutex } from "../src/locks.js";
import { runSheinDiscountExecution } from "../src/marketing/shein-discount-executor.js";
import {
  buildSouiTimeColumnTargetScript,
  resolveSellerHubOrigin,
} from "../src/marketing/shein-marketing-common.js";
import { runSheinMarketingInspect } from "../src/marketing/shein-marketing-inspect.js";
import { createDefaultJobRegistry } from "../src/registry.js";
import type { BrowserSessionProvider, JobExecutionContext, WorkerApiPort, ZiniaoBridge, ZiniaoPageDriver } from "../src/types.js";

function createMockDriver(overrides: {
  href?: string;
  blockedCaptchaOnReady?: boolean;
  existingDetailStockMode?: "unlimited" | "limited";
  existingDetailSkcs?: string[];
  preSubmitRows?: Array<{ skc: string; origUsd: number; activityUsd: number; dropPct: number }>;
  postSubmit?: Record<string, unknown>;
  detailRows?: Array<{ skc: string; origUsd: number; activityUsd: number; dropPct: number }>;
  listLookupItems?: Array<Record<string, unknown>>;
  captchaOnPostSubmit?: boolean;
} = {}) {
  const visits: string[] = [];
  const clicks: Array<{ x: number; y: number }> = [];
  const inputs: Array<{ selector: string; text: string; clear?: boolean }> = [];
  const execCalls: string[] = [];
  let submitClicks = 0;

  const driver: ZiniaoPageDriver = {
    ensureStoreReady: async () => ({
      connected: !overrides.blockedCaptchaOnReady,
      blockedCaptcha: Boolean(overrides.blockedCaptchaOnReady),
      href: overrides.href ?? "https://sellerhub.shein.com/#/home",
    }),
    visit: async (url) => {
      visits.push(url);
    },
    clickViewportCss: async (x, y) => {
      clicks.push({ x, y });
      if (x === 900 && y === 900) submitClicks += 1;
    },
    inputBySelector: async (selector, text, opts) => {
      inputs.push({ selector, text, ...(opts?.clear !== undefined ? { clear: opts.clear } : {}) });
    },
    exec: async (script) => {
      execCalls.push(script);
      if (script.includes("location.reload()")) {
        return { reloaded: true, href: overrides.href ?? "https://sellerhub.shein.com/#/mars/tools/list/1/0" };
      }
      if (script.includes("captchaPattern")) {
        return { blockedCaptcha: false, needsLogin: false, href: overrides.href ?? "https://sellerhub.shein.com/#/mars/tools/list/1/0" };
      }
      if (script.includes("const skcDetails = [];")) {
        return {
          ok: true,
          status: "待生效",
          stockMode: overrides.existingDetailStockMode ?? "unlimited",
          purchaseLimitMode: "unlimited",
          startText: "2027/01/01 04:56:00",
          endText: "2027/01/30 04:56:00",
          skcDetails:
            overrides.detailRows
            ?? (overrides.existingDetailSkcs ?? []).map((skc) => ({
              skc,
              origUsd: 55.55,
              activityUsd: 27.77,
              dropPct: 50.01,
            })),
        };
      }
      if (script.includes("detailUrl") && script.includes("activityId")) {
        return {
          ok: true,
          items: overrides.listLookupItems ?? [
            {
              activityId: "110602990",
              name: "#GS1466983#限时折扣#2027-01-01#降50%",
              status: "待生效",
              dropPct: 50,
              stockMode: "unlimited",
              purchaseLimitMode: "unlimited",
              startText: "2027/01/01 04:56:00",
              endText: "2027/01/30 04:56:00",
            },
          ],
        };
      }
      if (script.includes("platform_coupon")) {
        return {
          ok: true,
          items: [
            {
              campaignId: "34810",
              name: "平台优惠券 商家100%承担 可叠加 不可撤销",
              campaignType: "platform_coupon",
              status: "available",
              merchantFundedPct: 100,
              stacksWithLimitedDiscount: true,
              nonCancellable: true,
            },
          ],
        };
      }
      if (script.includes("scrollBehavior = \"auto\"")) {
        return { ok: true, expected: "04", hitText: "04", x: 120, y: 220 };
      }
      if (script.includes("picker_input_not_found")) {
        return { ok: true, x: 100, y: 100 };
      }
      if (script.includes("calendar_day_not_found")) {
        return { ok: true, x: 110, y: 150 };
      }
      if (script.includes("confirm_fill_button_not_found")) {
        return { ok: true, x: 300, y: 420 };
      }
      if (script.includes("add_products_button_not_found")) {
        return { ok: true, x: 200, y: 300 };
      }
      if (script.includes("submit_button_not_found")) {
        return { ok: true, x: 900, y: 900 };
      }
      if (script.includes("hasHighDropModal")) {
        if (overrides.captchaOnPostSubmit) {
          return { ok: true, blockedCaptcha: true, hasHighDropModal: false, modalRows: [], activityId: null };
        }
        return (
          overrides.postSubmit ?? {
            ok: true,
            blockedCaptcha: false,
            hasHighDropModal: false,
            modalRows: [],
            activityId: "110602560",
          }
        );
      }
      if (script.includes("stockMode") && script.includes("purchaseLimitMode") && script.includes("table tbody tr")) {
        return {
          ok: true,
          stockMode: "unlimited",
          purchaseLimitMode: "unlimited",
          rows: overrides.preSubmitRows ?? [
            { skc: "skc-1", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 },
          ],
        };
      }
      return { ok: true, x: 150, y: 150 };
    },
  };

  return {
    driver,
    visits,
    clicks,
    inputs,
    execCalls,
    getSubmitClicks: () => submitClicks,
  };
}

function makePayload(overrides: Partial<MarketingExecuteDiscountJobPayload> = {}): MarketingExecuteDiscountJobPayload {
  return {
    proposalId: "prop-1",
    storeId: "store-shoe-01",
    externalStoreId: "27876245102674",
    actionMode: "create_new",
    activityName: "#GS1466983#限时折扣#2026-12-31#降30%",
    targetDropPct: 30,
    stockMode: "unlimited",
    purchaseLimitMode: "unlimited",
    durationDays: 29,
    skcs: ["skc-1"],
    dryRun: false,
    ...overrides,
  };
}

describe("SHEIN marketing Ziniao executors", () => {
  test("resolves both sellerhub.shein.com and sso.geiwohuo.com origins and uses scrollBehavior=auto for SOUI picker", () => {
    expect(resolveSellerHubOrigin("https://sellerhub.shein.com/#/home")).toBe("https://sellerhub.shein.com");
    expect(resolveSellerHubOrigin("https://sso.geiwohuo.com/#/mars/tools/list/1/0")).toBe("https://sso.geiwohuo.com");
    const pickerScript = buildSouiTimeColumnTargetScript(0, "4");
    expect(pickerScript).toContain('scrollBehavior = "auto"');
    expect(pickerScript).toContain('"04"');
    expect(pickerScript).toContain("hitText === target");
  });

  test("marketing.shein.inspect runs strictly read-only across sso.geiwohuo.com, triggers spinner reload inside page exec, and scrapes campaigns", async () => {
    const mock = createMockDriver({
      href: "https://sso.geiwohuo.com/#/home",
      detailRows: [{ skc: "skc-1", origUsd: 55.55, activityUsd: 27.77, dropPct: 50 }],
    });
    const result = await runSheinMarketingInspect(mock.driver, {
      storeId: "store-shoe-01",
      externalStoreId: "27876245102674",
    });

    expect(result.status).toBe("ok");
    expect(result.origin).toBe("https://sso.geiwohuo.com");
    expect(mock.visits).toContain("https://sso.geiwohuo.com/#/mars/tools/list/1/0");
    expect(mock.visits).toContain("https://sso.geiwohuo.com/#/mbrs/marketing/activity/list");
    expect(mock.visits).toContain("https://sso.geiwohuo.com/#/mbrs/marketing/activity/hosting");
    expect(mock.execCalls.some((s) => s.includes("location.reload()"))).toBe(true);
    expect(result.discountCampaigns).toHaveLength(1);
    expect(result.platformCampaigns[0]?.campaignId).toBe("34810");
  });

  test("create_new fills inputs via transient selectors, re-queries confirm fill, submits once, and verifies detail read-back", async () => {
    const mock = createMockDriver({
      detailRows: [{ skc: "skc-1", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 }],
    });
    const res = await runSheinDiscountExecution(mock.driver, makePayload());

    expect(res.status).toBe("verified");
    expect(res.activityId).toBe("110602560");
    expect(res.submitClickCount).toBe(1);
    expect(mock.getSubmitClicks()).toBe(1);
    expect(mock.inputs.every((i) => i.clear === true)).toBe(true);
    expect(res.stepsOrder.indexOf("fill_drop_ratio")).toBeLessThan(
      res.stepsOrder.indexOf("requery_and_click_confirm_fill"),
    );
    expect(res.detailVerification?.verified).toBe(true);
  });

  test("dryRun stops strictly BEFORE clicking submit and returns preSubmitAudit", async () => {
    const mock = createMockDriver();
    const res = await runSheinDiscountExecution(mock.driver, makePayload({ dryRun: true }));

    expect(res.status).toBe("dry_run_verified");
    expect(res.dryRun).toBe(true);
    expect(res.submitClickCount).toBe(0);
    expect(mock.getSubmitClicks()).toBe(0);
    expect(res.preSubmitAudit?.passed).toBe(true);
  });

  test("append_existing rejects limited-stock target campaigns and succeeds for unlimited campaigns", async () => {
    const limitedMock = createMockDriver({ existingDetailStockMode: "limited" });
    const rejected = await runSheinDiscountExecution(
      limitedMock.driver,
      makePayload({ actionMode: "append_existing", targetActivityId: "109737815" }),
    );
    expect(rejected.status).toBe("failed");
    expect(rejected.errorCode).toBe("limited_stock_campaign_forbidden");
    expect(limitedMock.getSubmitClicks()).toBe(0);

    const okMock = createMockDriver({
      existingDetailStockMode: "unlimited",
      existingDetailSkcs: ["skc-existing"],
      detailRows: [
        { skc: "skc-existing", origUsd: 40, activityUsd: 28, dropPct: 30 },
        { skc: "skc-1", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 },
      ],
    });
    const ok = await runSheinDiscountExecution(
      okMock.driver,
      makePayload({ actionMode: "append_existing", targetActivityId: "109737025" }),
    );
    expect(ok.status).toBe("verified");
    expect(ok.detailVerification?.expectedSkcCount).toBe(2);
    expect(ok.detailVerification?.verifiedSkcCount).toBe(2);
  });

  test("seamless_renewal sets start/end dates BEFORE clicking 添加商品 and NEVER terminates running campaign", async () => {
    const mock = createMockDriver({
      preSubmitRows: [{ skc: "skc-1", origUsd: 55.55, activityUsd: 27.77, dropPct: 50.01 }],
      detailRows: [{ skc: "skc-1", origUsd: 55.55, activityUsd: 27.77, dropPct: 50.01 }],
    });
    const res = await runSheinDiscountExecution(
      mock.driver,
      makePayload({
        actionMode: "seamless_renewal",
        sourceActivityId: "105063510",
        sourceEndAt: "2027-01-01T12:55:46.000Z",
        activityName: "#GS1466983#限时折扣#2027-01-01#降50%",
        targetDropPct: 50,
      }),
    );

    expect(res.status).toBe("verified");
    expect(res.plannedStartAt).toBe("2027-01-01T12:56:00.000Z");
    const startIdx = res.stepsOrder.findIndex((s) => s.startsWith("set_start_time:"));
    const endIdx = res.stepsOrder.findIndex((s) => s.startsWith("set_end_time:"));
    const addIdx = res.stepsOrder.indexOf("click_add_products");
    expect(startIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(startIdx);
    expect(addIdx).toBeGreaterThan(endIdx);
    expect(mock.visits.some((u) => u.includes("edit") && u.includes("105063510"))).toBe(false);
  });

  test(">=50% modal approves within ±0.5% tolerance and rejects+cancels on unexpected drop %", async () => {
    const okMock = createMockDriver({
      preSubmitRows: [{ skc: "skc-1", origUsd: 55.55, activityUsd: 27.77, dropPct: 50.01 }],
      detailRows: [{ skc: "skc-1", origUsd: 55.55, activityUsd: 27.77, dropPct: 50.01 }],
      postSubmit: {
        ok: true,
        blockedCaptcha: false,
        hasHighDropModal: true,
        modalRows: [
          { skc: "skc-1", sku: "s1", origUsd: 55.55, activityUsd: 27.77, dropPct: 50.01 },
          { skc: "skc-1", sku: "s2", origUsd: 29.41, activityUsd: 14.7, dropPct: 50.02 },
        ],
        confirmRect: { x: 500, y: 600 },
        cancelRect: { x: 400, y: 600 },
        activityId: "110602990",
      },
    });
    const ok = await runSheinDiscountExecution(okMock.driver, makePayload({ targetDropPct: 50 }));
    expect(ok.status).toBe("verified");
    expect(ok.modalAudit?.triggered).toBe(true);
    expect(ok.modalAudit?.approved).toBe(true);
    expect(okMock.clicks).toContainEqual({ x: 500, y: 600 });

    const badMock = createMockDriver({
      preSubmitRows: [{ skc: "skc-1", origUsd: 55.55, activityUsd: 27.77, dropPct: 50.01 }],
      postSubmit: {
        ok: true,
        blockedCaptcha: false,
        hasHighDropModal: true,
        modalRows: [
          { skc: "skc-1", sku: "s1", origUsd: 55.55, activityUsd: 26.1, dropPct: 53.02 },
        ],
        confirmRect: { x: 500, y: 600 },
        cancelRect: { x: 400, y: 600 },
        activityId: null,
      },
    });
    const bad = await runSheinDiscountExecution(badMock.driver, makePayload({ targetDropPct: 50 }));
    expect(bad.status).toBe("failed");
    expect(bad.errorCode).toBe("high_drop_modal_mismatch");
    expect(bad.modalAudit?.approved).toBe(false);
    expect(badMock.clicks).toContainEqual({ x: 400, y: 600 });
    expect(badMock.clicks).not.toContainEqual({ x: 500, y: 600 });
  });

  test("ambiguous submit NEVER double-clicks submit and resolves Activity ID read-only from list", async () => {
    const mock = createMockDriver({
      postSubmit: { ok: true, blockedCaptcha: false, hasHighDropModal: false, modalRows: [], activityId: null },
      listLookupItems: [
        {
          activityId: "110602990",
          name: "#GS1466983#限时折扣#2026-12-31#降30%",
          status: "待生效",
          dropPct: 30,
          stockMode: "unlimited",
          purchaseLimitMode: "unlimited",
        },
      ],
      detailRows: [{ skc: "skc-1", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 }],
    });
    const res = await runSheinDiscountExecution(mock.driver, makePayload());
    expect(res.status).toBe("verified");
    expect(res.activityId).toBe("110602990");
    expect(res.submitClickCount).toBe(1);
    expect(mock.getSubmitClicks()).toBe(1);
    expect(res.stepsOrder).toContain("ambiguous_submit_readonly_list_lookup");
  });

  test("CAPTCHA bailout returns blocked_captcha and registry handler throws non-retryable FatalJobError", async () => {
    const mock = createMockDriver({ blockedCaptchaOnReady: true });
    const inspectRes = await runSheinMarketingInspect(mock.driver, {
      storeId: "store-shoe-01",
      externalStoreId: "27876245102674",
    });
    expect(inspectRes.status).toBe("blocked_captcha");
    expect(inspectRes.needsHuman).toBe(true);

    const registry = createDefaultJobRegistry();
    const handler = registry.get("marketing.shein.execute_discount")!;
    const now = new Date().toISOString();
    const ctx: JobExecutionContext = {
      job: {
        id: "00000000-0000-4000-8000-000000000099",
        type: "marketing.shein.execute_discount",
        capability: "ziniao",
        status: "running",
        payload: makePayload(),
        result: null,
        checkpoint: null,
        workerId: "w1",
        leaseExpiresAt: now,
        attempts: 1,
        maxAttempts: 1,
        errorCode: null,
        errorDetail: null,
        createdAt: now,
        updatedAt: now,
      } as JobRecord,
      config: {
        apiBaseUrl: "https://api.test",
        internalApiToken: "tok",
        workerId: "w1",
        capabilities: ["ziniao"],
        profileDir: "/tmp",
        ziniaoBin: "ziniao-cli",
        pollIntervalMs: 500,
        heartbeatIntervalMs: 5000,
        leaseSeconds: 60,
        leaseRenewIntervalMs: 20000,
        maxConcurrency: 1,
        headless: true,
      },
      workerApi: {} as WorkerApiPort,
      locks: new KeyedMutex(),
      browsers: { acquireSession: async () => { throw new Error("unused"); }, closeAll: async () => undefined } as BrowserSessionProvider,
      ziniao: {
        openStore: async ({ externalStoreId }) => ({ externalStoreId, connected: true }),
        verifyStoreConnection: async ({ externalStoreId }) => ({ externalStoreId, connected: true }),
        openPublishingPage: async () => ({ opened: true }),
        confirmAuthorization: async () => ({ confirmed: true }),
        runMarketAnalysis: async () => ({}),
        runMarketingExecuteDiscount: async () => ({
          proposalId: "prop-1",
          storeId: "store-shoe-01",
          actionMode: "create_new",
          status: "blocked_captcha",
          dryRun: false,
          needsHuman: true,
          submitClickCount: 0,
          stepsOrder: [],
          errorCode: "blocked_captcha",
          errorDetail: "needs_human: captcha encountered",
        }),
      } as ZiniaoBridge,
      signal: new AbortController().signal,
      reportProgress: async () => undefined,
    };

    await expect(handler.execute(ctx)).rejects.toBeInstanceOf(FatalJobError);
  });

  test("CliZiniaoBridge never invokes unsupported ZClaw CLI commands", async () => {
    const cliCalls: string[][] = [];
    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      execCommand: async (_bin, args) => {
        cliCalls.push(args);
        if (args[0] === "page" && args[1] === "list") {
          return {
            stdout: JSON.stringify({
              data: { pages: [{ targetId: "t1", url: "https://sellerhub.shein.com/#/home", selected: true }] },
            }),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            data: { result: JSON.stringify({ ok: true, href: "https://sellerhub.shein.com/#/mars/tools/list/1/0", items: [] }) },
          }),
          stderr: "",
        };
      },
    });

    await bridge.runMarketingInspect({
      externalStoreId: "27876245102674",
      storeId: "store-shoe-01",
    });

    for (const args of cliCalls) {
      const joined = args.join(" ");
      expect(joined).not.toMatch(/page locate|page frames|page exec --stdin|page close --target-id|page reload/);
    }
  });
});
