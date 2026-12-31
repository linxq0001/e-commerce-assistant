import { describe, expect, test } from "vitest";
import type { JobRecord, MarketingExecuteDiscountJobPayload } from "@commerce/contracts";
import { CliZiniaoBridge } from "../src/browser/ziniao-client.js";
import { FatalJobError } from "../src/errors.js";
import { KeyedMutex } from "../src/locks.js";
import { runSheinDiscountExecution } from "../src/marketing/shein-discount-executor.js";
import {
  buildDiscountCreateUrl,
  buildSouiTimeColumnTargetScript,
  formatLaDateTime,
  parseLaDateTimeToIso,
  resolveSellerHubOrigin,
} from "../src/marketing/shein-marketing-common.js";
import {
  buildDiscountDetailScrapeScript,
  buildDiscountListScrapeScript,
  buildPlatformCampaignScrapeScript,
  runSheinMarketingInspect,
} from "../src/marketing/shein-marketing-inspect.js";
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
  radioChecked?: boolean;
  pickerHeaderSequence?: Array<{ curYear: number; curMonth: number; matched: boolean }>;
  pickerReadBackValue?: string;
  timeColumnFail?: { reason: string; hitText: string };
  modalSelectedCount?: number;
  modalDisabledRowCount?: number;
  modalFoundSkcs?: string[];
  modalPages?: string[][];
  modalClosedOk?: boolean;
  nowIso?: string;
} = {}) {
  const visits: string[] = [];
  const clicks: Array<{ x: number; y: number }> = [];
  const inputs: Array<{ selector: string; text: string; clear?: boolean }> = [];
  const execCalls: string[] = [];
  let submitClicks = 0;
  let pickerNavCalls = 0;
  let modalPageIdx = 0;
  let pickerYear = "2027";
  let pickerMonth = "01";
  let pickerDay = "01";
  const pickerTime = ["00", "00", "00"];
  const currentPickerFormatted = () =>
    `${pickerYear}/${pickerMonth}/${pickerDay} ${pickerTime[0]}:${pickerTime[1]}:${pickerTime[2]}`;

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
      if (x === 460 && y === 290 && overrides.modalPages && modalPageIdx < overrides.modalPages.length - 1) {
        modalPageIdx += 1;
      }
    },
    inputBySelector: async (selector, text, opts) => {
      inputs.push({ selector, text, ...(opts?.clear !== undefined ? { clear: opts.clear } : {}) });
    },
    exec: async (script) => {
      execCalls.push(script);
      if (script.includes("isReady()")) {
        return { ready: true, href: overrides.href ?? "https://sellerhub.shein.com/#/home" };
      }
      if (script.includes("location.reload()")) {
        return { reloaded: true, href: overrides.href ?? "https://sellerhub.shein.com/#/mars/tools/list/1/0" };
      }
      if (script.includes("captchaPattern")) {
        return { blockedCaptcha: false, needsLogin: false, href: overrides.href ?? "https://sellerhub.shein.com/#/mars/tools/list/1/0" };
      }
      if (script.includes("const skcDetails = [];")) {
        const rows =
          overrides.detailRows
          ?? (overrides.existingDetailSkcs ?? []).map((skc) => ({
            skc,
            origUsd: 55.55,
            activityUsd: 27.77,
            dropPct: 50.01,
          }));
        return {
          ok: true,
          status: "待生效",
          stockMode: overrides.existingDetailStockMode ?? "unlimited",
          purchaseLimitMode: "unlimited",
          startText: "2027/01/01 04:56:00",
          endText: "2027/01/30 04:56:00",
          skcNames: [...new Set(rows.map((r) => r.skc))],
          skcDetails: rows,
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
        const colMatch = /lists\[(\d)\]/.exec(script);
        const valMatch = /const target = "(\d{2})"/.exec(script);
        if (colMatch && valMatch) {
          pickerTime[Number(colMatch[1])] = valMatch[1]!;
        }
        if (overrides.timeColumnFail) {
          return {
            ok: false,
            expected: "04",
            hitText: overrides.timeColumnFail.hitText,
            reason: overrides.timeColumnFail.reason,
          };
        }
        return { ok: true, expected: valMatch?.[1] ?? "04", hitText: valMatch?.[1] ?? "04", x: 120, y: 220 };
      }
      if (script.includes("picker_input_not_found") && script.includes("el.value")) {
        return { ok: true, value: overrides.pickerReadBackValue ?? currentPickerFormatted() };
      }
      if (script.includes("picker_input_not_found")) {
        return { ok: true, x: 100, y: 100 };
      }
      if (script.includes("day_picker_popover_not_found") && script.includes("header_info_unreadable")) {
        const diffMatch = /const diff = \((\d+) - curYear\) \* 12 \+ \((\d+) - curMonth\)/.exec(script);
        if (diffMatch) {
          pickerYear = diffMatch[1]!.padStart(4, "0");
          pickerMonth = diffMatch[2]!.padStart(2, "0");
        }
        if (overrides.pickerHeaderSequence && pickerNavCalls < overrides.pickerHeaderSequence.length) {
          const step = overrides.pickerHeaderSequence[pickerNavCalls++]!;
          return {
            ok: true,
            matched: step.matched,
            curYear: step.curYear,
            curMonth: step.curMonth,
            x: 240,
            y: 120,
          };
        }
        return { ok: true, matched: true, curYear: Number(pickerYear), curMonth: Number(pickerMonth) };
      }
      if (script.includes("calendar_day_not_found")) {
        const dayMatch = /const targetDay = String\((\d+)\)/.exec(script);
        if (dayMatch) pickerDay = dayMatch[1]!.padStart(2, "0");
        return { ok: true, x: 110, y: 150 };
      }
      if (script.includes("soui-datePicker-picker-footer-time")) {
        return { ok: true, alreadyOpen: false, x: 160, y: 310 };
      }
      if (script.includes("soui-radio-wrapper-checked") && script.includes("checked: false")) {
        return { checked: overrides.radioChecked ?? true };
      }
      if (script.includes("radio_not_found")) {
        return { ok: true, x: 140, y: 200 };
      }
      if (script.includes("modal_search_button_not_found")) {
        return { ok: true, x: 350, y: 240 };
      }
      if (script.includes("disabledRowCount")) {
        const pageSkcs = overrides.modalPages
          ? (overrides.modalPages[modalPageIdx] ?? [])
          : (overrides.modalFoundSkcs ?? ["skc-1"]);
        const hasNextPage = Boolean(
          overrides.modalPages && modalPageIdx < overrides.modalPages.length - 1,
        );
        return {
          ok: true,
          rowCount: pageSkcs.length,
          foundSkcs: pageSkcs,
          extraSkcs: [],
          disabledRowCount: overrides.modalDisabledRowCount ?? 0,
          rowSignature: `${pageSkcs.length}|${pageSkcs.join(",")}`,
          selectAllRect: { x: 180, y: 280 },
          hasNextPage,
          nextPageRect: hasNextPage ? { x: 460, y: 290 } : null,
        };
      }
      if (script.includes("selectedCount")) {
        const totalExpected = overrides.modalPages
          ? overrides.modalPages.reduce((sum, page) => sum + page.length, 0)
          : (overrides.modalFoundSkcs?.length ?? 1);
        return {
          ok: true,
          selectedCount: overrides.modalSelectedCount ?? totalExpected,
          confirmRect: { x: 420, y: 520 },
        };
      }
      if (script.includes("openModalCount")) {
        const totalModal = overrides.modalPages
          ? overrides.modalPages.reduce((sum, page) => sum + page.length, 0)
          : (overrides.modalFoundSkcs?.length ?? 1);
        return {
          ok: overrides.modalClosedOk ?? true,
          addedCount: (overrides.existingDetailSkcs?.length ?? 0) + totalModal,
        };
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
      if (script.includes("readCheckedMode") && script.includes("table tbody tr")) {
        return {
          ok: true,
          stockMode: "unlimited",
          purchaseLimitMode: "unlimited",
          rows: overrides.preSubmitRows ?? [
            { skc: "skc-1", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 },
          ],
        };
      }
      // Track latest picker target formatted string from readBackRes if needed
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
    expect(mock.visits).toContain("https://sso.geiwohuo.com/#/mbrs/marketing/list");
    expect(mock.visits).not.toContain("https://sso.geiwohuo.com/#/mbrs/marketing/activity/list");
    expect(mock.visits).not.toContain("https://sso.geiwohuo.com/#/mbrs/marketing/activity/hosting");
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
      { now: () => new Date("2026-12-31T04:00:00.000Z") },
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

  test("P0-3: navigates 2026/12 -> 2027/01 calendar header and fails loudly when elementFromPoint is occluded/null", async () => {
    const pickerScript = buildSouiTimeColumnTargetScript(0, "4");
    expect(pickerScript).not.toContain("|| el.textContent");
    expect(pickerScript).toContain("element_from_point_null");
    expect(pickerScript).toContain("element_from_point_mismatch");

    const navMock = createMockDriver({
      pickerHeaderSequence: [
        { curYear: 2026, curMonth: 12, matched: false },
        { curYear: 2027, curMonth: 1, matched: true },
      ],
      detailRows: [{ skc: "skc-1", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 }],
    });
    const navRes = await runSheinDiscountExecution(
      navMock.driver,
      makePayload({
        plannedStartAt: "2027-01-02T12:00:00.000Z",
        plannedEndAt: "2027-01-31T12:00:00.000Z",
      }),
      { now: () => new Date("2026-12-30T12:00:00.000Z") },
    );
    expect(navRes.status).toBe("verified");
    expect(navMock.clicks).toContainEqual({ x: 240, y: 120 });

    const occludedMock = createMockDriver({
      timeColumnFail: { reason: "element_from_point_mismatch", hitText: "05" },
    });
    const occludedRes = await runSheinDiscountExecution(occludedMock.driver, makePayload());
    expect(occludedRes.status).toBe("failed");
    expect(occludedRes.errorCode).toBe("time_picker_alignment_failed");
    expect(occludedRes.errorDetail).toContain("element_from_point_mismatch");

    const mismatchReadbackMock = createMockDriver({
      pickerReadBackValue: "2026/12/02 04:00:00",
    });
    const mismatchRes = await runSheinDiscountExecution(
      mismatchReadbackMock.driver,
      makePayload({
        plannedStartAt: "2027-01-02T12:00:00.000Z",
        plannedEndAt: "2027-01-31T12:00:00.000Z",
      }),
      { now: () => new Date("2026-12-30T12:00:00.000Z") },
    );
    expect(mismatchRes.status).toBe("failed");
    expect(mismatchRes.errorCode).toBe("time_picker_alignment_failed");
    expect(mismatchRes.errorDetail).toContain("picker_value_mismatch");
  });

  test("P0-4: refuses unchecked unlimited radio, validates .soui-modal SKC search/select-all, and parses plain-text >=50% modal rows", async () => {
    const radioFailMock = createMockDriver({ radioChecked: false });
    const radioFailRes = await runSheinDiscountExecution(radioFailMock.driver, makePayload());
    expect(radioFailRes.status).toBe("failed");
    expect(radioFailRes.errorCode).toBe("unlimited_radio_not_checked");

    const modalDisabledMock = createMockDriver({ modalDisabledRowCount: 1 });
    const modalDisabledRes = await runSheinDiscountExecution(modalDisabledMock.driver, makePayload());
    expect(modalDisabledRes.status).toBe("failed");
    expect(modalDisabledRes.errorCode).toBe("modal_disabled_skc_rows");

    const modalCountMock = createMockDriver({ modalSelectedCount: 0 });
    const modalCountRes = await runSheinDiscountExecution(modalCountMock.driver, makePayload());
    expect(modalCountRes.status).toBe("failed");
    expect(modalCountRes.errorCode).toBe("modal_selection_count_mismatch");

    const okModal = createMockDriver({
      detailRows: [{ skc: "skc-1", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 }],
    });
    const okRes = await runSheinDiscountExecution(okModal.driver, makePayload());
    expect(okRes.stepsOrder).toContain("click_modal_search");
    expect(okRes.stepsOrder).toContain("click_modal_select_all");
    expect(okRes.stepsOrder).toContain("confirm_add_products");
    expect(okRes.detailVerification?.skcNames).toEqual(["skc-1"]);

    // Verify generated scripts never contain old store-code/body.innerText bugs
    const listScript = buildDiscountListScrapeScript();
    expect(listScript).toContain("activity_id=");
    expect(listScript).toContain("#GS\\d+#");
    expect(listScript).toContain("ecaClickNextPage");

    const detailScript = buildDiscountDetailScrapeScript();
    expect(detailScript).toContain("readLabeledValue");
    expect(detailScript).toContain("ecaClickNextPage");
    expect(detailScript).not.toContain("/不限量/.test(bodyText)");

    // Verify plain-text >=50% modal rows (without origUsd/activityUsd) pass within ±0.5% and fail at 52.5%
    const plainModalOk = createMockDriver({
      preSubmitRows: [{ skc: "skc-1", origUsd: 55.55, activityUsd: 27.77, dropPct: 50.01 }],
      detailRows: [{ skc: "skc-1", origUsd: 55.55, activityUsd: 27.77, dropPct: 50.01 }],
      postSubmit: {
        ok: true,
        blockedCaptcha: false,
        hasHighDropModal: true,
        modalRows: [{ skc: "skc-1", sku: "I1234567890", dropPct: 50.01 }],
        confirmRect: { x: 500, y: 600 },
        cancelRect: { x: 400, y: 600 },
        activityId: "110602990",
      },
    });
    const plainOkRes = await runSheinDiscountExecution(plainModalOk.driver, makePayload({ targetDropPct: 50 }));
    expect(plainOkRes.status).toBe("verified");
    expect(plainOkRes.modalAudit).toMatchObject({ triggered: true, approved: true, listedCount: 1 });

    const plainModalBad = createMockDriver({
      preSubmitRows: [{ skc: "skc-1", origUsd: 55.55, activityUsd: 27.77, dropPct: 50.01 }],
      postSubmit: {
        ok: true,
        blockedCaptcha: false,
        hasHighDropModal: true,
        modalRows: [{ skc: "skc-1", sku: "I1234567890", dropPct: 52.5 }],
        confirmRect: { x: 500, y: 600 },
        cancelRect: { x: 400, y: 600 },
        activityId: null,
      },
    });
    const plainBadRes = await runSheinDiscountExecution(plainModalBad.driver, makePayload({ targetDropPct: 50 }));
    expect(plainBadRes.status).toBe("failed");
    expect(plainBadRes.errorCode).toBe("high_drop_modal_mismatch");
  });

  test("P0-3/P0-4/P1-4: executes generated DOM scripts directly for strict elementFromPoint, #GS store-code isolation, and multi-page .soui-pagination", async () => {
    // 1. P0-3: strict elementFromPoint returning null -> ok: false (no el.textContent fallback)
    const timeEl = {
      textContent: "04",
      offsetTop: 80,
      getBoundingClientRect: () => ({ left: 10, top: 100, width: 40, height: 24 }),
    };
    const fakeTimeList = {
      style: { scrollBehavior: "" },
      scrollTop: 0,
      getBoundingClientRect: () => ({ left: 0, top: 80, width: 60, height: 120 }),
      querySelectorAll: () => [timeEl],
    };
    const fakeDocNullHit = {
      querySelectorAll: (sel: string) =>
        sel.includes("soui-datePicker-time-list") ? [fakeTimeList] : [],
      elementFromPoint: () => null,
    };
    const nullHitResult = new Function("document", `return ${buildSouiTimeColumnTargetScript(0, "04")}`)(fakeDocNullHit) as {
      ok: boolean;
      reason?: string;
      hitText?: string;
    };
    expect(nullHitResult).toMatchObject({
      ok: false,
      reason: "element_from_point_null",
      hitText: "",
    });

    // 2. P0-4: #GS1466983# in name must NEVER be captured as activityId
    const fakeRow = {
      innerText: "#GS1466983#限时折扣#2027-01-01#降50% 开启 50% 不限量 不限购 2027/01/01 04:56:00 2027/01/30 04:56:00",
      querySelector: (sel: string) =>
        sel.includes("activity_id")
          ? { href: "https://sellerhub.shein.com/#/mars/tools/activity/detail?tool_id=30&activity_id=110602990", getAttribute: () => "#/mars/tools/activity/detail?tool_id=30&activity_id=110602990" }
          : null,
      querySelectorAll: () => [{ innerText: "#GS1466983#限时折扣#2027-01-01#降50%" }],
    };
    const listDoc = {
      body: { innerText: "", click: () => undefined },
      querySelector: () => null,
      querySelectorAll: (sel: string) => (sel.includes("table tbody tr") ? [fakeRow] : []),
    };
    const listResult = (await new Function("document", "location", `return ${buildDiscountListScrapeScript()}`)(
      listDoc,
      { href: "https://sellerhub.shein.com/#/mars/tools/list/1/0" },
    )) as { items: Array<{ activityId: string; name: string }> };
    expect(listResult.items).toHaveLength(1);
    expect(listResult.items[0]?.activityId).toBe("110602990");

    // 3. P1-4: multi-page .soui-pagination walks pages 1..3 and deduplicates SKCs
    let currentPage = 1;
    const pages = [
      [{ innerText: "sx26010100000000000001 Isku1 $40.00 $20.00 50%" }],
      [{ innerText: "sx26010100000000000002 Isku2 $40.00 $20.00 50%" }],
      [{ innerText: "sx26010100000000000003 Isku3 $40.00 $20.00 50%" }],
    ];
    const nextBtn = {
      className: "soui-pagination-next",
      disabled: false,
      getAttribute: () => null,
      closest: () => null,
      getBoundingClientRect: () => ({ width: 24, height: 24 }),
      click: () => {
        if (currentPage < pages.length) currentPage += 1;
      },
    };
    const pager = {
      querySelectorAll: (sel: string) => (sel.includes("soui-pagination-next") ? [nextBtn] : []),
    };
    const detailDoc = {
      body: { innerText: "活动状态：待生效\n活动库存：不限量\n每人限购：不限购\n2027/01/01 04:56:00 2027/01/30 04:56:00", click: () => undefined },
      querySelector: (sel: string) => (sel === ".soui-pagination" ? pager : null),
      querySelectorAll: (sel: string) => {
        if (sel.includes("table tbody tr")) return pages[currentPage - 1] ?? [];
        if (sel.includes("soui-descriptions-item")) {
          return [
            { innerText: "活动库存：不限量" },
            { innerText: "每人限购：不限购" },
          ];
        }
        return [];
      },
    };
    Object.defineProperty(nextBtn, "disabled", {
      get: () => currentPage >= pages.length,
      configurable: true,
    });
    const detailResult = (await new Function("document", "location", `return ${buildDiscountDetailScrapeScript()}`)(
      detailDoc,
      { href: "https://sellerhub.shein.com/#/mars/tools/activity/detail?tool_id=30&activity_id=110602990" },
    )) as { stockMode: string; purchaseLimitMode: string; skcNames: string[]; skcDetails: Array<{ skc: string }> };
    expect(detailResult.stockMode).toBe("unlimited");
    expect(detailResult.purchaseLimitMode).toBe("unlimited");
    expect(detailResult.skcNames).toEqual([
      "sx26010100000000000001",
      "sx26010100000000000002",
      "sx26010100000000000003",
    ]);
    expect(detailResult.skcDetails).toHaveLength(3);
  });

  test("P1-2: executor enforces 1..30 day window and rejects expired seamless_renewal sourceEndAt", async () => {
    const fixedNow = () => new Date("2026-12-31T04:00:00.000Z");
    const expiredMock = createMockDriver();
    const expiredRes = await runSheinDiscountExecution(
      expiredMock.driver,
      makePayload({
        actionMode: "seamless_renewal",
        sourceActivityId: "105063510",
        sourceEndAt: "2026-12-30T00:00:00.000Z",
      }),
      { now: fixedNow },
    );
    expect(expiredRes.status).toBe("failed");
    expect(expiredRes.errorCode).toBe("seamless_renewal_source_expired");

    const over30Mock = createMockDriver();
    const over30Res = await runSheinDiscountExecution(
      over30Mock.driver,
      makePayload({
        plannedStartAt: "2027-01-01T00:00:00.000Z",
        plannedEndAt: "2027-02-05T00:00:00.000Z",
      }),
      { now: fixedNow },
    );
    expect(over30Res.status).toBe("failed");
    expect(over30Res.errorCode).toBe("invalid_schedule_window");
  });

  test("P1-5: parseLaDateTimeToIso and formatLaDateTime round-trip cleanly across PST winter and PDT summer", () => {
    const winter = "2027/01/01 04:56:00";
    const winterIso = parseLaDateTimeToIso(winter);
    expect(winterIso).toBe("2027-01-01T12:56:00.000Z");
    expect(formatLaDateTime(new Date(winterIso!)).formatted).toBe(winter);

    const summer = "2027/07/01 04:56:00";
    const summerIso = parseLaDateTimeToIso(summer);
    expect(summerIso).toBe("2027-07-01T11:56:00.000Z");
    expect(formatLaDateTime(new Date(summerIso!)).formatted).toBe(summer);
  });

  test("P1-7: CliZiniaoBridge.createPageDriver().ensureStoreReady maps auto-login CAPTCHA reasons to blocked_captcha", async () => {
    for (const reason of ["captcha_or_challenge", "challenge_after_click"] as const) {
      const bridge = new CliZiniaoBridge({
        bin: "ziniao-cli",
        execCommand: async (_bin, args) => {
          if (args[0] === "page" && args[1] === "list") {
            return {
              stdout: JSON.stringify({
                data: { pages: [{ targetId: "t1", url: "https://sso.geiwohuo.com/login", selected: true }] },
              }),
              stderr: "",
            };
          }
          const b64Idx = args.indexOf("--base64");
          const decoded = b64Idx >= 0 ? Buffer.from(args[b64Idx + 1]!, "base64").toString("utf8") : "";
          if (decoded.includes("captchaPattern")) {
            return {
              stdout: JSON.stringify({
                ok: true,
                data: {
                  result: JSON.stringify({
                    blockedCaptcha: false,
                    needsLogin: true,
                    href: "https://sso.geiwohuo.com/login",
                  }),
                },
              }),
              stderr: "",
            };
          }
          return {
            stdout: JSON.stringify({
              ok: true,
              data: {
                result: JSON.stringify({
                  attempted: reason === "challenge_after_click",
                  loggedIn: false,
                  reason,
                  href: "https://sso.geiwohuo.com/login",
                }),
              },
            }),
            stderr: "",
          };
        },
      });
      const driver = bridge.createPageDriver("27876245102674");
      const ready = await driver.ensureStoreReady({
        externalStoreId: "27876245102674",
        storeId: "store-shoe-01",
      });
      expect(ready).toMatchObject({
        connected: false,
        blockedCaptcha: true,
        detailCode: "blocked_captcha",
      });
    }
  });

  test("P1-R1: create_new rolls stale queued plannedStartAt forward to now+15m and updates LA date in activityName", async () => {
    const fixedNow = new Date("2027-01-01T10:00:00.000Z"); // LA: 2027-01-01 02:00:00
    const staleStart = new Date(fixedNow.getTime() - 30 * 60_000).toISOString();
    const staleEnd = new Date(fixedNow.getTime() - 30 * 60_000 + 29 * 86_400_000).toISOString();
    const mock = createMockDriver({
      detailRows: [{ skc: "skc-1", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 }],
    });
    const res = await runSheinDiscountExecution(
      mock.driver,
      makePayload({
        actionMode: "create_new",
        activityName: "#GS1466983#限时折扣#2026-12-30#降30%",
        plannedStartAt: staleStart,
        plannedEndAt: staleEnd,
        durationDays: 29,
      }),
      { now: () => fixedNow },
    );
    expect(res.status).toBe("verified");
    expect(res.plannedStartAt).toBe("2027-01-01T10:15:00.000Z");
    expect(res.plannedEndAt).toBe("2027-01-30T10:15:00.000Z");
    expect(res.activityName).toBe("#GS1466983#限时折扣#2027-01-01#降30%");
    expect(mock.inputs[0]?.text).toBe("#GS1466983#限时折扣#2027-01-01#降30%");
  });

  test("Polish #2: .soui-modal iterates multiple pagination pages and selects all SKCs across pages", async () => {
    const mock = createMockDriver({
      modalPages: [["skc-1"], ["skc-2"]],
      preSubmitRows: [
        { skc: "skc-1", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 },
        { skc: "skc-2", origUsd: 40.0, activityUsd: 28.0, dropPct: 30.0 },
      ],
      detailRows: [
        { skc: "skc-1", origUsd: 42.54, activityUsd: 29.77, dropPct: 30.02 },
        { skc: "skc-2", origUsd: 40.0, activityUsd: 28.0, dropPct: 30.0 },
      ],
    });
    const res = await runSheinDiscountExecution(
      mock.driver,
      makePayload({ skcs: ["skc-1", "skc-2"] }),
    );
    expect(res.status).toBe("verified");
    expect(res.stepsOrder).toContain("click_modal_search");
    expect(res.stepsOrder).toContain("click_modal_select_all");
    expect(res.stepsOrder).toContain("click_modal_next_page");
    expect(res.stepsOrder).toContain("click_modal_select_all_page_2");
    expect(res.stepsOrder).toContain("confirm_add_products");
    expect(res.detailVerification?.skcNames).toEqual(["skc-1", "skc-2"]);
  });

  test("live DOM fixes #1-#5: horizontal 2-row header table, stale pageActivityId guard, USD prices, #/mbrs/marketing/list cards, and create datePicker/radio selectors", async () => {
    // Route fix #4 & #5
    expect(buildDiscountCreateUrl("https://sso.geiwohuo.com/#/home")).toBe(
      "https://sso.geiwohuo.com/#/mars/tools/activity/add?tool_id=30&fallbackMenu=%2Fmars%2Ftools%2Flist",
    );

    // Fix #2 & #3: horizontal 2-row table header + USD42.74/USD23.50 + rowspan child SKUs + computed dropPct
    const mkCell = (text: string) => ({ innerText: text });
    const headerRows = [
      { querySelectorAll: () => [mkCell("活动名称："), mkCell("活动ID："), mkCell("活动类型："), mkCell("活动库存：")] },
      { querySelectorAll: () => [mkCell("#GS1466983#限时折扣#2026-12-31#降45%"), mkCell("110600580"), mkCell("限时折扣"), mkCell("不限量")] },
      { querySelectorAll: () => [mkCell("活动状态："), mkCell("活动周期：")] },
      { querySelectorAll: () => [mkCell("开启"), mkCell("2026/12/30 20:11:27 - 2027/01/28 20:11:27(America/Los_Angeles)")] },
    ];
    const bodyRows = [
      { innerText: "供方货号：773782418191 SKC: sx260901100391479272605 金色、CN41 SKU: I4mti0wazzfl6t USD42.74 USD23.50 450" },
      { innerText: "金色、CN36 SKU: I2mti0waygkmos USD42.74 USD23.50" },
    ];
    const detailDoc = {
      body: { innerText: "110600580 不限量 开启", click: () => undefined },
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel === "table tr") return headerRows;
        if (sel.includes("table tbody tr")) return bodyRows;
        return [];
      },
    };
    const detailRes = (await new Function("document", "location", `return ${buildDiscountDetailScrapeScript()}`)(
      detailDoc,
      { href: "https://sso.geiwohuo.com/#/mars/tools/activity/detail?tool_id=30&activity_id=110600580" },
    )) as {
      pageActivityId?: string;
      name?: string;
      status: string;
      stockMode: string;
      startText: string;
      endText: string;
      skcNames: string[];
      skcDetails: Array<{ skc: string; sku?: string; origUsd: number; activityUsd: number; dropPct: number }>;
    };
    expect(detailRes.pageActivityId).toBe("110600580");
    expect(detailRes.name).toBe("#GS1466983#限时折扣#2026-12-31#降45%");
    expect(detailRes.status).toBe("开启");
    expect(detailRes.stockMode).toBe("unlimited");
    expect(detailRes.startText).toBe("2026/12/30 20:11:27");
    expect(detailRes.endText).toBe("2027/01/28 20:11:27");
    expect(detailRes.skcNames).toEqual(["sx260901100391479272605"]);
    expect(detailRes.skcDetails).toHaveLength(2);
    expect(detailRes.skcDetails[0]).toMatchObject({ origUsd: 42.74, activityUsd: 23.5, dropPct: 45.02 });
    expect(detailRes.skcDetails[1]).toMatchObject({ skc: "sx260901100391479272605", sku: "I2mti0waygkmos", origUsd: 42.74, activityUsd: 23.5 });

    // Fix #1 & #2: stale detail returning mismatched pageActivityId or "unknown" NEVER corrupts valid list-page status
    const staleMock = createMockDriver({
      href: "https://sso.geiwohuo.com/#/home",
      listLookupItems: [
        {
          activityId: "110600580",
          name: "#GS1466983#限时折扣#2026-12-31#降45%",
          status: "开启",
          dropPct: 45,
          stockMode: "unlimited",
          purchaseLimitMode: "unlimited",
          startText: "2026/12/30 20:11:27",
          endText: "2027/01/28 20:11:27",
        },
      ],
    });
    const origExec = staleMock.driver.exec;
    staleMock.driver.exec = async (script, timeoutMs) => {
      if (script.includes("const skcDetails = [];")) {
        return {
          ok: true,
          pageActivityId: "110602990",
          status: "unknown",
          stockMode: "unknown",
          purchaseLimitMode: "unknown",
          startText: "2027/01/01 04:56:00",
          endText: "2027/01/30 04:56:00",
          skcNames: ["sx-wrong"],
          skcDetails: [{ skc: "sx-wrong", origUsd: 10, activityUsd: 5, dropPct: 50 }],
        };
      }
      return origExec(script, timeoutMs);
    };
    const inspectRes = await runSheinMarketingInspect(staleMock.driver, {
      storeId: "store-shoe-01",
      externalStoreId: "27876245102674",
    });
    expect(inspectRes.discountCampaigns[0]?.status).toBe("active");
    expect(inspectRes.discountCampaigns[0]?.stockMode).toBe("unlimited");
    expect(inspectRes.discountCampaigns[0]?.skcNames).toEqual([]);

    // Fix #4: #/mbrs/marketing/list activityNameAndId cards scrape 65118, 65106, and 34810
    const mkCard = (anchorText: string, cardText: string) => {
      const card = {
        innerText: cardText,
        querySelectorAll: (sel: string) => (sel.includes("activityNameAndId") ? [{}] : []),
        parentElement: null,
      };
      return { innerText: anchorText, parentElement: card };
    };
    const anchors = [
      mkCard(
        "超级爆品第5期｜常规活动｜全托/半托（本地） 65118 | 超级爆品",
        "超级爆品第5期｜常规活动｜全托/半托（本地） 65118 | 超级爆品 活动 2026/12/31 08:00:00 ~ 2027/01/31 07:59:59 报名数：50 / 50",
      ),
      mkCard(
        "新品活动第140期｜常规活动 65106 | 新品",
        "新品活动第140期｜常规活动 65106 | 新品 活动 2027/01/03 08:00:00 ~ 2027/01/10 07:59:59 报名数：5 / 5",
      ),
      mkCard(
        "平台优惠券招商活动 34810 | 优惠券",
        "平台优惠券招商活动 34810 | 优惠券 活动 2026/02/28 08:00:00 ~ 长期有效 报名数：0 / 433",
      ),
    ];
    const platDoc = {
      body: { innerText: "活动托管 New 运行中" },
      querySelectorAll: (sel: string) => (sel.includes("activityNameAndId") ? anchors : []),
    };
    const platRes = (await new Function("document", "location", `return ${buildPlatformCampaignScrapeScript("available")}`)(
      platDoc,
      { href: "https://sso.geiwohuo.com/#/mbrs/marketing/list" },
    )) as { items: Array<{ campaignId: string; status: string; hostedCount: number; eligibleCount: number; campaignType: string; endText?: string }> };
    expect(platRes.items).toHaveLength(3);
    expect(platRes.items[0]).toMatchObject({ campaignId: "65118", status: "hosted", hostedCount: 50, eligibleCount: 50, campaignType: "platform_activity" });
    expect(platRes.items[1]).toMatchObject({ campaignId: "65106", status: "hosted", hostedCount: 5, eligibleCount: 5, campaignType: "platform_activity" });
    expect(platRes.items[2]).toMatchObject({ campaignId: "34810", status: "available", hostedCount: 0, eligibleCount: 433, campaignType: "platform_coupon" });
    expect(platRes.items[2]?.endText).toBeUndefined();

    // Fix #5: executor scripts reference .soui-datePicker-wrapper input, -disable cells, prefix radio matcher, and USD prices
    const execMock = createMockDriver();
    await runSheinDiscountExecution(execMock.driver, makePayload({ dryRun: true }));
    expect(execMock.execCalls.some((s) => s.includes(".soui-datePicker-wrapper input"))).toBe(true);
    expect(execMock.execCalls.some((s) => s.includes("/bound|other|disable/i"))).toBe(true);
    expect(execMock.execCalls.some((s) => s.includes("matchesRadioLabel"))).toBe(true);
    expect(execMock.execCalls.some((s) => s.includes("(?:USD|\\$)"))).toBe(true);
    expect(execMock.visits[0]).toBe(
      "https://sellerhub.shein.com/#/mars/tools/activity/add?tool_id=30&fallbackMenu=%2Fmars%2Ftools%2Flist",
    );
  });
});
