import type {
  DiscountSkuAuditRow,
  MarketingExecuteDiscountJobPayload,
  MarketingExecuteDiscountJobResult,
} from "@commerce/contracts";
import type { ZiniaoPageDriver } from "../types.js";
import {
  auditPreSubmitSkuRows,
  buildDiscountCreateUrl,
  buildDiscountDetailUrl,
  buildDiscountEditUrl,
  buildDiscountListUrl,
  buildListReloadIfSpinnerScript,
  buildSouiTimeColumnTargetScript,
  formatLaDateTime,
  HIGH_DROP_MODAL_TOLERANCE_PCT,
  isCaptchaChallengeResult,
  normalizeCampaignStatus,
  normalizeStockMode,
  resolveSellerHubOrigin,
  validateHighDropModalRows,
  verifyDetailReadbackRows,
} from "./shein-marketing-common.js";
import {
  buildDiscountDetailScrapeScript,
  buildDiscountListScrapeScript,
} from "./shein-marketing-inspect.js";

const DAY_MS = 86_400_000;
const FIFTEEN_MIN_MS = 15 * 60_000;
const SEAMLESS_RENEWAL_OFFSET_MS = 14_000;
const MAX_SKCS_PER_CAMPAIGN = 500;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : String(value).trim();
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const cleaned = value.replace(/[$,¥%\s]/g, "");
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function parseSkuAuditRows(rawRows: unknown): DiscountSkuAuditRow[] {
  if (!Array.isArray(rawRows)) return [];
  const rows: DiscountSkuAuditRow[] = [];
  for (const raw of rawRows) {
    const r = asRecord(raw);
    const skc = asString(r.skc);
    const origUsd = asNumber(r.origUsd);
    const activityUsd = asNumber(r.activityUsd);
    if (!skc || origUsd === null || origUsd <= 0 || activityUsd === null || activityUsd < 0) {
      continue;
    }
    const computedDrop = ((origUsd - activityUsd) / origUsd) * 100;
    const dropPct = asNumber(r.dropPct) ?? Math.round(computedDrop * 100) / 100;
    const sku = asString(r.sku);
    const size = asString(r.size);
    rows.push({
      skc,
      ...(sku ? { sku } : {}),
      ...(size ? { size } : {}),
      origUsd,
      activityUsd,
      dropPct,
    });
  }
  return rows;
}

async function setSouiDateTimePicker(
  driver: ZiniaoPageDriver,
  pickerLabel: "start" | "end",
  targetDate: Date,
  stepsOrder: string[],
): Promise<{ ok: boolean; formatted: string; error?: string }> {
  const parts = formatLaDateTime(targetDate);
  const openRes = await driver.exec(
    `(() => {
      const inputs = Array.from(document.querySelectorAll("input[placeholder*='开始'], input[placeholder*='结束'], input[placeholder*='时间'], input[class*='date']"));
      const el = inputs[${pickerLabel === "start" ? 0 : 1}];
      if (!el) return { ok: false, reason: "picker_input_not_found" };
      const rect = el.getBoundingClientRect();
      return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`,
    15_000,
  );
  if (!openRes?.ok || typeof openRes.x !== "number" || typeof openRes.y !== "number") {
    return { ok: false, formatted: parts.formatted, error: `picker_open_failed:${pickerLabel}` };
  }
  await driver.clickViewportCss(openRes.x, openRes.y);

  // Select calendar day cell.
  const dayRes = await driver.exec(
    `(() => {
      const targetDay = String(Number(${JSON.stringify(parts.day)}));
      const cells = Array.from(document.querySelectorAll("[class*='day'], td")).filter((el) => String(el.textContent || "").trim() === targetDay && !/disabled|other-month/i.test(String(el.className || "")));
      const cell = cells[0];
      if (!cell) return { ok: false, reason: "calendar_day_not_found" };
      const rect = cell.getBoundingClientRect();
      return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`,
    15_000,
  );
  if (!dayRes?.ok || typeof dayRes.x !== "number" || typeof dayRes.y !== "number") {
    return { ok: false, formatted: parts.formatted, error: `calendar_day_failed:${pickerLabel}` };
  }
  await driver.clickViewportCss(dayRes.x, dayRes.y);

  // Scroll & click hour, minute, second columns with scrollBehavior="auto" and hitText check.
  const values: Array<[0 | 1 | 2, string]> = [
    [0, parts.hour],
    [1, parts.minute],
    [2, parts.second],
  ];
  for (const [colIdx, value] of values) {
    const colRes = await driver.exec(buildSouiTimeColumnTargetScript(colIdx, value), 15_000);
    if (!colRes?.ok || typeof colRes.x !== "number" || typeof colRes.y !== "number") {
      return {
        ok: false,
        formatted: parts.formatted,
        error: `soui_time_column_mismatch:${pickerLabel}:${colIdx}:expected=${value}:hit=${asString(colRes?.hitText)}`,
      };
    }
    await driver.clickViewportCss(colRes.x, colRes.y);
  }

  // Confirm datetime picker popover if a confirm button is present.
  const confirmRes = await driver.exec(
    `(() => {
      const btn = Array.from(document.querySelectorAll("button")).find((b) => /^(确定|确认|OK)$/.test(String(b.textContent || "").trim()));
      if (!btn) return { ok: false };
      const rect = btn.getBoundingClientRect();
      return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`,
    15_000,
  );
  if (confirmRes?.ok && typeof confirmRes.x === "number" && typeof confirmRes.y === "number") {
    await driver.clickViewportCss(confirmRes.x, confirmRes.y);
  }

  stepsOrder.push(`set_${pickerLabel}_time:${parts.formatted}`);
  return { ok: true, formatted: parts.formatted };
}

async function markAndInput(
  driver: ZiniaoPageDriver,
  locatorScript: string,
  text: string,
  attrName: string,
): Promise<{ ok: boolean; error?: string }> {
  const prep = await driver.exec(locatorScript, 15_000);
  if (!prep?.ok) {
    return { ok: false, error: asString(prep?.reason) || "input_element_not_found" };
  }
  await driver.inputBySelector(`[${attrName}="1"]`, text, { clear: true });
  await driver.exec(
    `(() => { const el = document.querySelector('[${attrName}="1"]'); if (el) el.removeAttribute(${JSON.stringify(attrName)}); return { ok: true }; })()`,
    10_000,
  );
  return { ok: true };
}

function buildInputMarkerScript(kind: "activity_name" | "skc_search" | "drop_ratio", attrName: string): string {
  const matcher =
    kind === "activity_name"
      ? `el.tagName === "INPUT" && /活动名称|请输入活动名称/i.test((el.placeholder || "") + " " + ((el.closest("label,div")?.textContent) || ""))`
      : kind === "skc_search"
        ? `el.tagName === "TEXTAREA" || /SKC|多个.*换行|搜索/i.test(el.placeholder || "")`
        : `el.tagName === "INPUT" && /请输入降幅比例|降幅/.test(el.placeholder || "")`;
  return `(() => {
    const candidates = Array.from(document.querySelectorAll("input, textarea"));
    const el = candidates.find((el) => ${matcher});
    if (!el) return { ok: false, reason: "${kind}_not_found" };
    el.setAttribute(${JSON.stringify(attrName)}, "1");
    return { ok: true };
  })()`;
}

function resolveScheduleWindow(
  payload: MarketingExecuteDiscountJobPayload,
  now: Date,
): { start: Date; end: Date; startLa: string; endLa: string } {
  const durationMs = payload.durationDays * DAY_MS;
  let start: Date;
  if (payload.actionMode === "seamless_renewal" && payload.sourceEndAt) {
    start = new Date(Date.parse(payload.sourceEndAt) + SEAMLESS_RENEWAL_OFFSET_MS);
  } else if (payload.plannedStartAt && Number.isFinite(Date.parse(payload.plannedStartAt))) {
    start = new Date(Date.parse(payload.plannedStartAt));
  } else {
    start = new Date(now.getTime() + FIFTEEN_MIN_MS);
  }
  const end =
    payload.plannedEndAt && Number.isFinite(Date.parse(payload.plannedEndAt))
      && payload.actionMode !== "seamless_renewal"
      ? new Date(Date.parse(payload.plannedEndAt))
      : new Date(start.getTime() + durationMs);
  return {
    start,
    end,
    startLa: formatLaDateTime(start).formatted,
    endLa: formatLaDateTime(end).formatted,
  };
}

function captchaBailout(
  payload: MarketingExecuteDiscountJobPayload,
  detail: string,
  stepsOrder: string[],
  submitClickCount: number,
): MarketingExecuteDiscountJobResult {
  return {
    proposalId: payload.proposalId,
    storeId: payload.storeId,
    actionMode: payload.actionMode,
    status: "blocked_captcha",
    dryRun: payload.dryRun,
    needsHuman: true,
    activityName: payload.activityName,
    submitClickCount,
    stepsOrder,
    errorCode: "blocked_captcha",
    errorDetail: `needs_human: ${detail}`,
  };
}

/**
 * Executes a SHEIN `限时折扣-半托管US` (`tool_id=30`) operation via `ZiniaoPageDriver`.
 * Enforces:
 * - Only `不限量` + `不限购`, `5% <= drop <= 90%`, `<= 30 days`, `<= 500 SKCs`
 * - `seamless_renewal` sets dates BEFORE clicking `添加商品` and NEVER terminates running campaigns
 * - `append_existing` rejects `限量` campaigns and capacity overflow
 * - Re-queries `确认填入` coordinates AFTER typing into `请输入降幅比例`
 * - `dryRun` stops BEFORE clicking `提交`
 * - `>= 50%` modal verifies all SKU drops within ±0.5% before clicking `继续提交`
 * - NEVER double-clicks `提交`; ambiguous submit falls back to read-only list lookup
 * - Mandatory post-submit detail-page read-back verification
 */
export async function runSheinDiscountExecution(
  driver: ZiniaoPageDriver,
  payload: MarketingExecuteDiscountJobPayload,
  options: { now?: () => Date } = {},
): Promise<MarketingExecuteDiscountJobResult> {
  const nowFn = options.now ?? (() => new Date());
  const stepsOrder: string[] = [];
  let submitClickCount = 0;

  // Hard pre-flight safety validation before touching the browser.
  if (payload.stockMode !== "unlimited" || payload.purchaseLimitMode !== "unlimited") {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "unlimited_mode_required",
      errorDetail: "限时折扣执行仅允许 不限量 / 不限购 模式。",
    };
  }
  if (payload.skcs.length === 0 || payload.skcs.length > MAX_SKCS_PER_CAMPAIGN) {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "invalid_skc_count",
      errorDetail: `SKC 数量必须在 1 到 ${MAX_SKCS_PER_CAMPAIGN} 之间。`,
    };
  }
  if (payload.actionMode === "append_existing" && !payload.targetActivityId) {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "target_activity_id_required",
      errorDetail: "append_existing 模式必须提供 targetActivityId。",
    };
  }

  const ready = await driver.ensureStoreReady({
    externalStoreId: payload.externalStoreId ?? payload.storeId,
    storeId: payload.storeId,
    ...(payload.externalStoreName ? { externalStoreName: payload.externalStoreName } : {}),
  });
  if (ready.blockedCaptcha) {
    return captchaBailout(payload, "检测到图形验证码或安全验证，未执行折扣提交。", stepsOrder, 0);
  }
  if (!ready.connected) {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "needs_login",
      dryRun: payload.dryRun,
      needsHuman: true,
      submitClickCount: 0,
      stepsOrder,
      errorCode: ready.detailCode ?? "ziniao_login_required",
      errorDetail: "紫鸟店铺登录已过期，请重新登录后再执行。",
    };
  }

  const origin = resolveSellerHubOrigin(ready.href);
  const windowTimes = resolveScheduleWindow(payload, nowFn());

  let existingSkcs: string[] = [];
  if (payload.actionMode === "append_existing") {
    const targetId = payload.targetActivityId!;
    const detailUrl = buildDiscountDetailUrl(origin, targetId);
    await driver.visit(detailUrl);
    stepsOrder.push(`inspect_target:${targetId}`);
    const detail = await driver.exec(buildDiscountDetailScrapeScript(), 30_000);
    if (isCaptchaChallengeResult(detail)) {
      return captchaBailout(payload, `检查目标活动 ${targetId} 时遇到安全验证。`, stepsOrder, 0);
    }
    const stockMode = normalizeStockMode(asString(detail?.stockMode));
    if (stockMode !== "unlimited") {
      return {
        proposalId: payload.proposalId,
        storeId: payload.storeId,
        actionMode: payload.actionMode,
        status: "failed",
        dryRun: payload.dryRun,
        needsHuman: false,
        activityId: targetId,
        submitClickCount: 0,
        stepsOrder,
        errorCode: "limited_stock_campaign_forbidden",
        errorDetail: `禁止向非不限量活动 ${targetId}（stockMode=${stockMode}）追加 SKC。`,
      };
    }
    existingSkcs = Array.isArray(detail?.skcDetails)
      ? detail.skcDetails
          .map(asRecord)
          .map((d) => asString(d.skc))
          .filter(Boolean)
      : [];
    const totalAfterAppend = new Set([...existingSkcs, ...payload.skcs]).size;
    if (totalAfterAppend > MAX_SKCS_PER_CAMPAIGN) {
      return {
        proposalId: payload.proposalId,
        storeId: payload.storeId,
        actionMode: payload.actionMode,
        status: "failed",
        dryRun: payload.dryRun,
        needsHuman: false,
        activityId: targetId,
        submitClickCount: 0,
        stepsOrder,
        errorCode: "campaign_capacity_exceeded",
        errorDetail: `追加后 SKC 总数 ${totalAfterAppend} 超过上限 ${MAX_SKCS_PER_CAMPAIGN}。`,
      };
    }
    await driver.visit(buildDiscountEditUrl(origin, targetId));
    stepsOrder.push(`open_edit:${targetId}`);
  } else {
    // Both `create_new` and `seamless_renewal` open the create form —
    // `seamless_renewal` NEVER terminates or modifies the running campaign!
    await driver.visit(buildDiscountCreateUrl(origin));
    stepsOrder.push("open_create");

    const nameRes = await markAndInput(
      driver,
      buildInputMarkerScript("activity_name", "data-eca-name"),
      payload.activityName,
      "data-eca-name",
    );
    if (!nameRes.ok) {
      return {
        proposalId: payload.proposalId,
        storeId: payload.storeId,
        actionMode: payload.actionMode,
        status: "failed",
        dryRun: payload.dryRun,
        needsHuman: false,
        submitClickCount: 0,
        stepsOrder,
        errorCode: "activity_name_input_failed",
        errorDetail: nameRes.error ?? "未能填写活动名称。",
      };
    }
    stepsOrder.push("fill_activity_name");

    // CRITICAL LIVE RULE: Set start & end dates BEFORE clicking `添加商品`
    // so SHEIN does not reject seamless renewals as overlapping the active campaign.
    const startPicker = await setSouiDateTimePicker(driver, "start", windowTimes.start, stepsOrder);
    if (!startPicker.ok) {
      return {
        proposalId: payload.proposalId,
        storeId: payload.storeId,
        actionMode: payload.actionMode,
        status: "failed",
        dryRun: payload.dryRun,
        needsHuman: false,
        submitClickCount: 0,
        stepsOrder,
        errorCode: "time_picker_alignment_failed",
        errorDetail: startPicker.error ?? "开始时间选择器对齐失败。",
      };
    }
    const endPicker = await setSouiDateTimePicker(driver, "end", windowTimes.end, stepsOrder);
    if (!endPicker.ok) {
      return {
        proposalId: payload.proposalId,
        storeId: payload.storeId,
        actionMode: payload.actionMode,
        status: "failed",
        dryRun: payload.dryRun,
        needsHuman: false,
        submitClickCount: 0,
        stepsOrder,
        errorCode: "time_picker_alignment_failed",
        errorDetail: endPicker.error ?? "结束时间选择器对齐失败。",
      };
    }

    // Select 不限量 + 不限购.
    for (const label of ["不限量", "不限购"]) {
      const radioRes = await driver.exec(
        `(() => {
          const el = Array.from(document.querySelectorAll("label, span, [role='radio']")).find((n) => String(n.textContent || "").trim() === ${JSON.stringify(label)});
          if (!el) return { ok: false };
          const rect = el.getBoundingClientRect();
          return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        })()`,
        15_000,
      );
      if (radioRes?.ok && typeof radioRes.x === "number" && typeof radioRes.y === "number") {
        await driver.clickViewportCss(radioRes.x, radioRes.y);
        stepsOrder.push(`select:${label}`);
      }
    }
  }

  // Click 添加商品 AFTER dates are set!
  const addBtn = await driver.exec(
    `(() => {
      const btn = Array.from(document.querySelectorAll("button, [role='button']")).find((b) => /添加商品/.test(String(b.textContent || "")));
      if (!btn) return { ok: false, reason: "add_products_button_not_found" };
      const rect = btn.getBoundingClientRect();
      return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`,
    15_000,
  );
  if (!addBtn?.ok || typeof addBtn.x !== "number" || typeof addBtn.y !== "number") {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "add_products_button_not_found",
      errorDetail: "未找到「添加商品」按钮。",
    };
  }
  await driver.clickViewportCss(addBtn.x, addBtn.y);
  stepsOrder.push("click_add_products");

  const skcInputRes = await markAndInput(
    driver,
    buildInputMarkerScript("skc_search", "data-eca-skc"),
    payload.skcs.join("\n"),
    "data-eca-skc",
  );
  if (!skcInputRes.ok) {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "skc_input_failed",
      errorDetail: skcInputRes.error ?? "未能填入 SKC 列表。",
    };
  }
  stepsOrder.push("fill_skc_list");

  const confirmAddRes = await driver.exec(
    `(() => {
      const btn = Array.from(document.querySelectorAll("button")).find((b) => /确认添加|确定|全选并添加/.test(String(b.textContent || "").trim()));
      if (!btn) return { ok: false };
      const rect = btn.getBoundingClientRect();
      return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`,
    15_000,
  );
  if (confirmAddRes?.ok && typeof confirmAddRes.x === "number" && typeof confirmAddRes.y === "number") {
    await driver.clickViewportCss(confirmAddRes.x, confirmAddRes.y);
    stepsOrder.push("confirm_add_products");
  }

  // Fill batch drop % and RE-QUERY `确认填入` coordinates AFTER typing (layout shifts vertically!).
  const dropInputRes = await markAndInput(
    driver,
    buildInputMarkerScript("drop_ratio", "data-eca-drop"),
    String(payload.targetDropPct),
    "data-eca-drop",
  );
  if (!dropInputRes.ok) {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "drop_ratio_input_failed",
      errorDetail: dropInputRes.error ?? "未能填入降幅比例。",
    };
  }
  stepsOrder.push("fill_drop_ratio");

  const confirmFillBtn = await driver.exec(
    `(() => {
      const btn = Array.from(document.querySelectorAll("button, [role='button']")).find((b) => /确认填入/.test(String(b.textContent || "").trim()));
      if (!btn) return { ok: false, reason: "confirm_fill_button_not_found" };
      const rect = btn.getBoundingClientRect();
      return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`,
    15_000,
  );
  if (!confirmFillBtn?.ok || typeof confirmFillBtn.x !== "number" || typeof confirmFillBtn.y !== "number") {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "confirm_fill_button_not_found",
      errorDetail: "填入降幅后未重新定位到「确认填入」按钮。",
    };
  }
  await driver.clickViewportCss(confirmFillBtn.x, confirmFillBtn.y);
  stepsOrder.push("requery_and_click_confirm_fill");

  // Pre-submit SKU table audit.
  const preSubmitRaw = await driver.exec(
    `(() => {
      const bodyText = String((document.body && document.body.innerText) || "");
      const stockMode = /不限量/.test(bodyText) ? "unlimited" : /限量/.test(bodyText) ? "limited" : "unknown";
      const purchaseLimitMode = /不限购/.test(bodyText) ? "unlimited" : /限购/.test(bodyText) ? "limited" : "unknown";
      const rows = Array.from(document.querySelectorAll("table tbody tr")).map((tr) => {
        const text = String(tr.innerText || "").replace(/\\s+/g, " ").trim();
        const skcMatch = /(s[a-z]\\d{12,25})/i.exec(text);
        const prices = (text.match(/\\$\\s*\\d+(?:\\.\\d{1,2})?/g) || []).map((p) => Number(p.replace(/[^0-9.]/g, "")));
        const dropMatch = /(\\d+(?:\\.\\d+)?)\\s*%/.exec(text);
        return skcMatch ? { skc: skcMatch[1], origUsd: prices[0] ?? null, activityUsd: prices[1] ?? null, dropPct: dropMatch ? Number(dropMatch[1]) : null } : null;
      }).filter(Boolean);
      return { ok: true, stockMode, purchaseLimitMode, rows };
    })()`,
    30_000,
  );
  if (isCaptchaChallengeResult(preSubmitRaw)) {
    return captchaBailout(payload, "提交前核验阶段检测到安全验证。", stepsOrder, 0);
  }
  const expectedAuditSkcs = [...new Set([...existingSkcs, ...payload.skcs])];
  const preSubmitAudit = auditPreSubmitSkuRows(
    parseSkuAuditRows(preSubmitRaw?.rows),
    payload.skcs,
    payload.targetDropPct,
    normalizeStockMode(asString(preSubmitRaw?.stockMode || "unlimited")),
    normalizeStockMode(asString(preSubmitRaw?.purchaseLimitMode || "unlimited")),
    HIGH_DROP_MODAL_TOLERANCE_PCT,
  );
  stepsOrder.push("pre_submit_audit");

  if (!preSubmitAudit.passed) {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      activityName: payload.activityName,
      plannedStartAt: windowTimes.start.toISOString(),
      plannedEndAt: windowTimes.end.toISOString(),
      startLa: windowTimes.startLa,
      endLa: windowTimes.endLa,
      submitClickCount: 0,
      stepsOrder,
      preSubmitAudit,
      errorCode: "pre_submit_audit_failed",
      errorDetail: `提交前核验未通过：${preSubmitAudit.mismatches.join("; ")}`,
    };
  }

  // DRY RUN: stop strictly BEFORE clicking `提交`.
  if (payload.dryRun) {
    stepsOrder.push("dry_run_stopped_before_submit");
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "dry_run_verified",
      dryRun: true,
      needsHuman: false,
      activityId: payload.targetActivityId ?? null,
      activityName: payload.activityName,
      plannedStartAt: windowTimes.start.toISOString(),
      plannedEndAt: windowTimes.end.toISOString(),
      startLa: windowTimes.startLa,
      endLa: windowTimes.endLa,
      submitClickCount: 0,
      stepsOrder,
      preSubmitAudit,
    };
  }

  // Single idempotent `提交` click — NEVER double-click!
  const submitBtn = await driver.exec(
    `(() => {
      const btn = Array.from(document.querySelectorAll("button")).find((b) => /^提交$/.test(String(b.textContent || "").trim()));
      if (!btn) return { ok: false, reason: "submit_button_not_found" };
      const rect = btn.getBoundingClientRect();
      return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`,
    15_000,
  );
  if (!submitBtn?.ok || typeof submitBtn.x !== "number" || typeof submitBtn.y !== "number") {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: false,
      needsHuman: false,
      activityName: payload.activityName,
      submitClickCount: 0,
      stepsOrder,
      preSubmitAudit,
      errorCode: "submit_button_not_found",
      errorDetail: "未找到「提交」按钮。",
    };
  }
  await driver.clickViewportCss(submitBtn.x, submitBtn.y);
  submitClickCount += 1;
  stepsOrder.push("click_submit_once");

  // Inspect post-submit response for CAPTCHA, >=50% confirmation modal, or activityId.
  const postSubmit = await driver.exec(
    `(() => {
      const bodyText = String((document.body && document.body.innerText) || "");
      const captcha = /请完成安全验证|拖动滑块|滑动验证|图形验证码|形状点选|拼图|旋转/.test(bodyText);
      const hasHighDropModal = /请检查skc活动价格降幅|是否继续提交/.test(bodyText);
      const modalRows = hasHighDropModal
        ? Array.from(document.querySelectorAll("[role='dialog'] table tbody tr, .modal table tbody tr")).map((tr) => {
            const text = String(tr.innerText || "").replace(/\\s+/g, " ").trim();
            const skcMatch = /(s[a-z]\\d{12,25})/i.exec(text);
            const prices = (text.match(/\\$\\s*\\d+(?:\\.\\d{1,2})?/g) || []).map((p) => Number(p.replace(/[^0-9.]/g, "")));
            const dropMatch = /(\\d+(?:\\.\\d+)?)\\s*%/.exec(text);
            return skcMatch ? { skc: skcMatch[1], origUsd: prices[0] ?? null, activityUsd: prices[1] ?? null, dropPct: dropMatch ? Number(dropMatch[1]) : null } : null;
          }).filter(Boolean)
        : [];
      const confirmBtn = hasHighDropModal
        ? Array.from(document.querySelectorAll("[role='dialog'] button, .modal button, button")).find((b) => /继续提交/.test(String(b.textContent || "").trim()))
        : null;
      const cancelBtn = hasHighDropModal
        ? Array.from(document.querySelectorAll("[role='dialog'] button, .modal button, button")).find((b) => /取消/.test(String(b.textContent || "").trim()))
        : null;
      const idMatch = /activity_id=(\\d{7,12})/.exec(String(location.href || "")) || /活动\\s*ID[：:\\s]*(\\d{7,12})/i.exec(bodyText);
      return {
        ok: true,
        blockedCaptcha: captcha,
        hasHighDropModal,
        modalRows,
        confirmRect: confirmBtn ? (() => { const r = confirmBtn.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })() : null,
        cancelRect: cancelBtn ? (() => { const r = cancelBtn.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })() : null,
        activityId: idMatch ? idMatch[1] : null,
      };
    })()`,
    30_000,
  );

  if (isCaptchaChallengeResult(postSubmit)) {
    return captchaBailout(payload, "提交后遇到图形验证码或安全验证，未重复提交。", stepsOrder, submitClickCount);
  }

  let modalAudit: MarketingExecuteDiscountJobResult["modalAudit"];
  let resolvedActivityId = asString(postSubmit?.activityId) || payload.targetActivityId || null;

  if (postSubmit?.hasHighDropModal === true) {
    const modalRows = parseSkuAuditRows(postSubmit.modalRows);
    const modalValidation = validateHighDropModalRows(
      modalRows,
      payload.targetDropPct,
      HIGH_DROP_MODAL_TOLERANCE_PCT,
    );
    modalAudit = {
      triggered: true,
      approved: modalValidation.passed,
      listedCount: modalRows.length,
      mismatches: modalValidation.mismatches,
    };
    stepsOrder.push(modalValidation.passed ? "high_drop_modal_verified" : "high_drop_modal_rejected");

    if (!modalValidation.passed) {
      const cancelRect = asRecord(postSubmit.cancelRect);
      if (typeof cancelRect.x === "number" && typeof cancelRect.y === "number") {
        await driver.clickViewportCss(cancelRect.x, cancelRect.y);
      }
      return {
        proposalId: payload.proposalId,
        storeId: payload.storeId,
        actionMode: payload.actionMode,
        status: "failed",
        dryRun: false,
        needsHuman: false,
        activityName: payload.activityName,
        submitClickCount,
        stepsOrder,
        preSubmitAudit,
        modalAudit,
        errorCode: "high_drop_modal_mismatch",
        errorDetail: `≥50% 降幅确认弹窗中存在超出 ±${HIGH_DROP_MODAL_TOLERANCE_PCT}% 容差的 SKU：${modalValidation.mismatches.join("; ")}`,
      };
    }

    const confirmRect = asRecord(postSubmit.confirmRect);
    if (typeof confirmRect.x === "number" && typeof confirmRect.y === "number") {
      await driver.clickViewportCss(confirmRect.x, confirmRect.y);
      stepsOrder.push("click_continue_submit_once");
      const afterModal = await driver.exec(
        `(() => {
          const idMatch = /activity_id=(\\d{7,12})/.exec(String(location.href || "")) || /活动\\s*ID[：:\\s]*(\\d{7,12})/i.exec(String((document.body && document.body.innerText) || ""));
          return { activityId: idMatch ? idMatch[1] : null };
        })()`,
        20_000,
      );
      resolvedActivityId = asString(afterModal?.activityId) || resolvedActivityId;
    }
  }

  // If submit response was ambiguous (no Activity ID yet), verify READ-ONLY on list page.
  // NEVER double-click `提交`!
  if (!resolvedActivityId) {
    stepsOrder.push("ambiguous_submit_readonly_list_lookup");
    await driver.visit(buildDiscountListUrl(origin));
    await driver.exec(buildListReloadIfSpinnerScript(), 15_000);
    const listLookup = await driver.exec(buildDiscountListScrapeScript(), 30_000);
    const match = (Array.isArray(listLookup?.items) ? listLookup.items.map(asRecord) : []).find(
      (item) => asString(item.name) === payload.activityName || asString(item.name).includes(payload.activityName),
    );
    resolvedActivityId = match ? asString(match.activityId) : null;
  }

  if (!resolvedActivityId) {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "verification_mismatch",
      dryRun: false,
      needsHuman: true,
      activityId: null,
      activityName: payload.activityName,
      submitClickCount,
      stepsOrder,
      preSubmitAudit,
      ...(modalAudit ? { modalAudit } : {}),
      errorCode: "activity_id_unresolved",
      errorDetail: "提交结果不明确且列表页未检索到对应活动名称，已禁止重复提交，请人工只读核实。",
    };
  }

  // Mandatory detail-page read-back verification.
  const detailUrl = buildDiscountDetailUrl(origin, resolvedActivityId);
  await driver.visit(detailUrl);
  stepsOrder.push(`readback_detail:${resolvedActivityId}`);
  const detail = await driver.exec(buildDiscountDetailScrapeScript(), 30_000);
  if (isCaptchaChallengeResult(detail)) {
    return captchaBailout(
      payload,
      `回读活动 ${resolvedActivityId} 详情页时遇到安全验证，活动可能已提交，请人工核对。`,
      stepsOrder,
      submitClickCount,
    );
  }
  const detailRows = parseSkuAuditRows(detail?.skcDetails);
  const readback = verifyDetailReadbackRows(
    detailRows,
    expectedAuditSkcs,
    payload.targetDropPct,
    HIGH_DROP_MODAL_TOLERANCE_PCT,
  );
  const detailVerification = {
    verified: readback.verified,
    detailUrl,
    campaignStatus: normalizeCampaignStatus(asString(detail?.status)),
    stockMode: normalizeStockMode(asString(detail?.stockMode)),
    purchaseLimitMode: normalizeStockMode(asString(detail?.purchaseLimitMode)),
    expectedSkcCount: readback.expectedSkcCount,
    verifiedSkcCount: readback.verifiedSkcCount,
    missingSkcs: readback.missingSkcs,
    mismatchedSkcs: readback.mismatchedSkcs,
    ...(asString(detail?.startText) ? { startLa: asString(detail?.startText) } : {}),
    ...(asString(detail?.endText) ? { endLa: asString(detail?.endText) } : {}),
  };

  return {
    proposalId: payload.proposalId,
    storeId: payload.storeId,
    actionMode: payload.actionMode,
    status: readback.verified ? "verified" : "verification_mismatch",
    dryRun: false,
    needsHuman: !readback.verified,
    activityId: resolvedActivityId,
    activityName: payload.activityName,
    plannedStartAt: windowTimes.start.toISOString(),
    plannedEndAt: windowTimes.end.toISOString(),
    startLa: windowTimes.startLa,
    endLa: windowTimes.endLa,
    submitClickCount,
    stepsOrder,
    preSubmitAudit,
    ...(modalAudit ? { modalAudit } : {}),
    detailVerification,
    ...(readback.verified
      ? {}
      : {
          errorCode: "detail_readback_mismatch",
          errorDetail: `详情页回读不一致：missing=${readback.missingSkcs.join(",")}, mismatched=${readback.mismatchedSkcs.join(",")}`,
        }),
  };
}
