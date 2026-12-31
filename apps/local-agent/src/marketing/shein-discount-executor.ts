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
  buildDomReadyWaitScript,
  buildListReloadIfSpinnerScript,
  buildSouiTimeColumnTargetScript,
  formatLaDateTime,
  HIGH_DROP_MODAL_TOLERANCE_PCT,
  isCaptchaChallengeResult,
  normalizeCampaignStatus,
  normalizeStockMode,
  resolveSellerHubOrigin,
  validateModalDropRows,
  verifyDetailReadbackRows,
  type ModalDropAuditRow,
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

function parseModalDropRows(rawRows: unknown): ModalDropAuditRow[] {
  if (!Array.isArray(rawRows)) return [];
  const rows: ModalDropAuditRow[] = [];
  for (const raw of rawRows) {
    const r = asRecord(raw);
    const skc = asString(r.skc);
    let dropPct = asNumber(r.dropPct);
    if (dropPct === null) {
      const origUsd = asNumber(r.origUsd);
      const activityUsd = asNumber(r.activityUsd);
      if (origUsd !== null && origUsd > 0 && activityUsd !== null && activityUsd >= 0) {
        dropPct = Math.round((((origUsd - activityUsd) / origUsd) * 100) * 100) / 100;
      }
    }
    if (!skc || dropPct === null) continue;
    const sku = asString(r.sku);
    rows.push({
      skc,
      ...(sku ? { sku } : {}),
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
  const targetYear = Number(parts.year);
  const targetMonth = Number(parts.month);
  const targetDay = Number(parts.day);
  const pickerIdx = pickerLabel === "start" ? 0 : 1;

  const openRes = await driver.exec(
    `(() => {
      const selector = ".soui-datePicker-wrapper input, .soui-datePicker input, input[readonly][placeholder='请选择'], input[placeholder*='开始'], input[placeholder*='结束'], input[placeholder*='时间'], input[class*='date']";
      const all = Array.from(document.querySelectorAll(selector));
      const visible = all.filter((el) => {
        if (!el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const inputs = visible.length > 0 ? visible : all;
      const el = inputs[${pickerIdx}];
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

  // Navigate year/month strictly inside the active visible .soui-datePicker-day-picker popover.
  let navMatched = false;
  for (let step = 0; step < 36; step += 1) {
    const navRes = await driver.exec(
      `(() => {
        const isVisible = (el) => {
          if (!el || !el.getBoundingClientRect) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const popovers = Array.from(document.querySelectorAll(".soui-datePicker-day-picker")).filter(isVisible);
        const popover = popovers[popovers.length - 1];
        if (!popover) return { ok: false, reason: "day_picker_popover_not_found" };
        const infoEls = Array.from(popover.querySelectorAll(".soui-datePicker-picker-header-info"));
        const infoParts = infoEls.map((e) => String(e.textContent || "").trim()).filter(Boolean);
        const headerFallback = popover.querySelector(".soui-datePicker-picker-header");
        const infoText = (infoParts.length > 0 ? infoParts.join("-") : String((headerFallback && headerFallback.textContent) || "")).replace(/\\s+/g, " ").trim();
        const ymMatch = /(\\d{4})\\D+(\\d{1,2})/.exec(infoText);
        if (!ymMatch) return { ok: false, reason: "header_info_unreadable", infoText };
        const curYear = Number(ymMatch[1]);
        const curMonth = Number(ymMatch[2]);
        const diff = (${targetYear} - curYear) * 12 + (${targetMonth} - curMonth);
        if (diff === 0) return { ok: true, matched: true, curYear, curMonth };
        const icons = Array.from(popover.querySelectorAll(".soui-datePicker-picker-header-icon")).filter(isVisible);
        icons.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
        if (icons.length < 2) return { ok: false, reason: "header_icons_missing", count: icons.length };
        let btn;
        if (icons.length >= 4) {
          btn = diff >= 12 ? icons[3] : diff <= -12 ? icons[0] : diff > 0 ? icons[2] : icons[1];
        } else {
          btn = diff > 0 ? icons[icons.length - 1] : icons[0];
        }
        const rect = btn.getBoundingClientRect();
        return {
          ok: true,
          matched: false,
          curYear,
          curMonth,
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        };
      })()`,
      15_000,
    );
    if (!navRes?.ok) {
      return {
        ok: false,
        formatted: parts.formatted,
        error: `picker_month_navigation_failed:${pickerLabel}:${asString(navRes?.reason)}`,
      };
    }
    if (navRes.matched === true) {
      navMatched = true;
      break;
    }
    if (typeof navRes.x !== "number" || typeof navRes.y !== "number") {
      return {
        ok: false,
        formatted: parts.formatted,
        error: `picker_month_navigation_failed:${pickerLabel}:missing_icon_coords`,
      };
    }
    await driver.clickViewportCss(navRes.x, navRes.y);
  }
  if (!navMatched) {
    return {
      ok: false,
      formatted: parts.formatted,
      error: `picker_month_navigation_failed:${pickerLabel}:max_steps_exceeded`,
    };
  }

  // Select in-month calendar day cell strictly inside the active .soui-datePicker-day-picker.
  const dayRes = await driver.exec(
    `(() => {
      const isVisible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const popovers = Array.from(document.querySelectorAll(".soui-datePicker-day-picker")).filter(isVisible);
      const popover = popovers[popovers.length - 1];
      if (!popover) return { ok: false, reason: "day_picker_popover_not_found" };
      const targetDay = String(${targetDay});
      const cells = Array.from(popover.querySelectorAll(".soui-datePicker-picker-cell")).filter((el) => {
        const cls = String(el.className || "");
        if (/bound|other|disable/i.test(cls)) return false;
        if (el.getAttribute("aria-disabled") === "true") return false;
        return String(el.textContent || "").trim() === targetDay;
      });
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

  // Open .soui-datePicker-time-picker by clicking .soui-datePicker-picker-footer-time container top area
  // (rect.left + 50, rect.top + 6 hitting the DIV, NOT the zero-height child SPAN).
  const openTimeRes = await driver.exec(
    `(() => {
      const isVisible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const timePopover = Array.from(document.querySelectorAll(".soui-datePicker-time-picker")).find(isVisible);
      if (timePopover) return { ok: true, alreadyOpen: true };
      const popovers = Array.from(document.querySelectorAll(".soui-datePicker-day-picker")).filter(isVisible);
      const popover = popovers[popovers.length - 1];
      const footerTime = popover ? popover.querySelector(".soui-datePicker-picker-footer-time") : null;
      if (!footerTime) return { ok: true, alreadyOpen: false, skipped: true };
      const rect = footerTime.getBoundingClientRect();
      const x = rect.left + Math.min(50, Math.max(4, rect.width / 2));
      const y = rect.top + Math.min(6, Math.max(2, rect.height / 2));
      return { ok: true, alreadyOpen: false, x, y };
    })()`,
    15_000,
  );
  if (
    openTimeRes?.ok
    && openTimeRes.alreadyOpen === false
    && typeof openTimeRes.x === "number"
    && typeof openTimeRes.y === "number"
  ) {
    await driver.clickViewportCss(openTimeRes.x, openTimeRes.y);
  }

  // Scroll & click hour, minute, second columns one at a time with strict hitText assertion.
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
        error: `soui_time_column_mismatch:${pickerLabel}:${colIdx}:expected=${value}:hit=${asString(colRes?.hitText)}:reason=${asString(colRes?.reason)}`,
      };
    }
    await driver.clickViewportCss(colRes.x, colRes.y);
  }

  // Confirm datetime picker popover scoped strictly to the active visible popover;
  // live Shineout datetime pickers may omit an explicit confirm button, so dismiss outside.
  const confirmRes = await driver.exec(
    `(() => {
      const isVisible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const popovers = Array.from(document.querySelectorAll(".soui-datePicker-day-picker, .soui-datePicker-time-picker, .soui-datePicker-picker")).filter(isVisible);
      const popover = popovers[popovers.length - 1];
      if (!popover) return { ok: false };
      const wrapper = popover.closest(".soui-datePicker-picker-wrapper") || popover;
      const btn = Array.from(wrapper.querySelectorAll("button")).find((b) => isVisible(b) && /^(确定|确认|OK)$/.test(String(b.textContent || "").trim()));
      if (btn) {
        const rect = btn.getBoundingClientRect();
        return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }
      const pRect = wrapper.getBoundingClientRect();
      const safeX = 260;
      const safeY = Math.max(80, Math.min(115, pRect.top - 40));
      return { ok: false, dismissX: safeX, dismissY: safeY };
    })()`,
    15_000,
  );
  if (confirmRes?.ok && typeof confirmRes.x === "number" && typeof confirmRes.y === "number") {
    await driver.clickViewportCss(confirmRes.x, confirmRes.y);
  } else if (typeof confirmRes?.dismissX === "number" && typeof confirmRes?.dismissY === "number") {
    await driver.clickViewportCss(confirmRes.dismissX, confirmRes.dismissY);
    await driver.exec(
      buildDomReadyWaitScript({
        absentSelector: ".soui-datePicker-day-picker, .soui-datePicker-time-picker",
        timeoutMs: 1_500,
      }),
      4_000,
    );
  }

  // Read back the picker input .value and assert exact match with parts.formatted.
  const readBackRes = await driver.exec(
    `(() => {
      const selector = ".soui-datePicker-wrapper input, .soui-datePicker input, input[readonly][placeholder='请选择'], input[placeholder*='开始'], input[placeholder*='结束'], input[placeholder*='时间'], input[class*='date']";
      const all = Array.from(document.querySelectorAll(selector));
      const visible = all.filter((el) => {
        if (!el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const inputs = visible.length > 0 ? visible : all;
      const el = inputs[${pickerIdx}];
      if (!el) return { ok: false, reason: "picker_input_not_found" };
      const value = String(el.value || "").replace(/-/g, "/").replace(/\\s+/g, " ").trim();
      return { ok: true, value };
    })()`,
    15_000,
  );
  if (readBackRes?.ok && typeof readBackRes.value === "string") {
    const normalizedVal = readBackRes.value.replace(/-/g, "/").replace(/\s+/g, " ").trim();
    if (normalizedVal !== parts.formatted) {
      return {
        ok: false,
        formatted: parts.formatted,
        error: `picker_value_mismatch:${pickerLabel}:expected=${parts.formatted}:actual=${normalizedVal}`,
      };
    }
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
  if (kind === "activity_name") {
    return `(() => {
      const formItems = Array.from(document.querySelectorAll(".soui-form-item, [class*='form-item']"));
      let el = null;
      for (const item of formItems) {
        const label = item.querySelector(".soui-form-label, label, [class*='form-label']");
        if (label && /活动名称/.test(String(label.textContent || ""))) {
          el = item.querySelector("input[placeholder='请输入'], input[type='text'], input:not([type='hidden'])");
          if (el) break;
        }
      }
      if (!el) {
        el = Array.from(document.querySelectorAll("input")).find(
          (i) => /#限时折扣#/.test(String(i.value || "")) || /活动名称/.test(String(i.placeholder || "")),
        ) || null;
      }
      if (!el) return { ok: false, reason: "activity_name_not_found" };
      el.setAttribute(${JSON.stringify(attrName)}, "1");
      return { ok: true };
    })()`;
  }
  if (kind === "skc_search") {
    return `(() => {
      const isVisible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const modals = Array.from(document.querySelectorAll(".soui-modal, [role='dialog'], .modal")).filter(isVisible);
      const scope = modals[modals.length - 1];
      if (!scope) return { ok: false, reason: "add_products_modal_not_found" };
      let el = scope.querySelector("textarea[placeholder='回车换行,每行1个']");
      if (!el) {
        const formItems = Array.from(scope.querySelectorAll(".soui-form-item, [class*='form-item']"));
        for (const item of formItems) {
          if (/商品\\s*SKC|SKC/i.test(String(item.textContent || ""))) {
            el = item.querySelector("textarea");
            if (el) break;
          }
        }
      }
      if (!el) {
        el = Array.from(scope.querySelectorAll("textarea")).find(isVisible) || null;
      }
      if (!el) return { ok: false, reason: "skc_search_not_found" };
      el.setAttribute(${JSON.stringify(attrName)}, "1");
      return { ok: true };
    })()`;
  }
  return `(() => {
    const candidates = Array.from(document.querySelectorAll("input"));
    const el = candidates.find((el) => /请输入降幅比例|降幅/.test(String(el.placeholder || "")));
    if (!el) return { ok: false, reason: "drop_ratio_not_found" };
    el.setAttribute(${JSON.stringify(attrName)}, "1");
    return { ok: true };
  })()`;
}

const GENERATED_CAMPAIGN_NAME_DATE_RE =
  /^(#[^#]+#限时折扣#)\d{4}-\d{2}-\d{2}(#降\d+%(?:#\d+)?)$/;

function rollForwardLaCampaignNameDate(activityName: string, start: Date): string {
  const match = GENERATED_CAMPAIGN_NAME_DATE_RE.exec(activityName);
  if (!match) return activityName;
  const parts = formatLaDateTime(start);
  return `${match[1]}${parts.year}-${parts.month}-${parts.day}${match[2]}`;
}

function resolveScheduleWindow(
  payload: MarketingExecuteDiscountJobPayload,
  now: Date,
):
  | { ok: true; start: Date; end: Date; startLa: string; endLa: string; activityName: string }
  | { ok: false; errorCode: string; errorDetail: string } {
  if (!Number.isFinite(payload.durationDays) || payload.durationDays < 1 || payload.durationDays > 30) {
    return {
      ok: false,
      errorCode: "invalid_duration",
      errorDetail: `活动持续天数必须在 1 到 30 天之间（当前：${payload.durationDays}）。`,
    };
  }
  const durationMs = payload.durationDays * DAY_MS;
  let start: Date;
  if (payload.actionMode === "seamless_renewal" && payload.sourceEndAt) {
    const sourceEndMs = Date.parse(payload.sourceEndAt);
    if (!Number.isFinite(sourceEndMs)) {
      return {
        ok: false,
        errorCode: "invalid_schedule_window",
        errorDetail: `无效的 sourceEndAt: ${payload.sourceEndAt}`,
      };
    }
    if (sourceEndMs <= now.getTime()) {
      return {
        ok: false,
        errorCode: "seamless_renewal_source_expired",
        errorDetail: `原活动结束时间 ${payload.sourceEndAt} 已过期，禁止创建过去的无缝接档活动。`,
      };
    }
    start = new Date(sourceEndMs + SEAMLESS_RENEWAL_OFFSET_MS);
  } else if (payload.plannedStartAt && Number.isFinite(Date.parse(payload.plannedStartAt))) {
    start = new Date(Date.parse(payload.plannedStartAt));
  } else {
    start = new Date(now.getTime() + FIFTEEN_MIN_MS);
  }
  let end =
    payload.plannedEndAt && Number.isFinite(Date.parse(payload.plannedEndAt))
      && payload.actionMode !== "seamless_renewal"
      ? new Date(Date.parse(payload.plannedEndAt))
      : new Date(start.getTime() + durationMs);

  let activityName = payload.activityName;
  if (payload.actionMode !== "append_existing") {
    const originalSpanMs = end.getTime() - start.getTime();
    if (originalSpanMs <= 0 || originalSpanMs < DAY_MS - 1_000 || originalSpanMs > 30 * DAY_MS + 1_000) {
      return {
        ok: false,
        errorCode: "invalid_schedule_window",
        errorDetail: `活动持续时长必须在 1 到 30 天之间（当前：${(originalSpanMs / DAY_MS).toFixed(2)} 天）。`,
      };
    }
    if (payload.actionMode === "create_new" && start.getTime() <= now.getTime()) {
      // Queue delay pushed a create_new start time into the past: roll forward to now + 15 min.
      start = new Date(now.getTime() + FIFTEEN_MIN_MS);
      end = new Date(start.getTime() + originalSpanMs);
      activityName = rollForwardLaCampaignNameDate(payload.activityName, start);
    } else if (start.getTime() <= now.getTime()) {
      return {
        ok: false,
        errorCode: "invalid_schedule_window",
        errorDetail: `活动开始时间 (${start.toISOString()}) 必须晚于当前时间 (${now.toISOString()})。`,
      };
    }
  }

  return {
    ok: true,
    start,
    end,
    startLa: formatLaDateTime(start).formatted,
    endLa: formatLaDateTime(end).formatted,
    activityName,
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
  if (!windowTimes.ok) {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: windowTimes.errorCode,
      errorDetail: windowTimes.errorDetail,
    };
  }

  let existingSkcs: string[] = [];
  if (payload.actionMode === "append_existing") {
    const targetId = payload.targetActivityId!;
    const detailUrl = buildDiscountDetailUrl(origin, targetId);
    await driver.visit(detailUrl);
    await driver.exec(
      buildDomReadyWaitScript({
        selector: "table, .soui-table, [role='table']",
        textPattern: "活动库存|活动状态|限购",
        timeoutMs: 10_000,
      }),
      12_000,
    );
    stepsOrder.push(`inspect_target:${targetId}`);
    const detail = await driver.exec(buildDiscountDetailScrapeScript(), 60_000);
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
    const detailSkcNames = Array.isArray(detail?.skcNames)
      ? detail.skcNames.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      : [];
    const detailRowsSkcs = Array.isArray(detail?.skcDetails)
      ? detail.skcDetails
          .map(asRecord)
          .map((d) => asString(d.skc))
          .filter(Boolean)
      : [];
    existingSkcs = [...new Set([...detailSkcNames, ...detailRowsSkcs])];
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
    await driver.exec(
      buildDomReadyWaitScript({
        selector: "button, .soui-form-item",
        textPattern: "添加商品|降幅",
        timeoutMs: 10_000,
      }),
      12_000,
    );
    stepsOrder.push(`open_edit:${targetId}`);
  } else {
    // Both `create_new` and `seamless_renewal` open the create form —
    // `seamless_renewal` NEVER terminates or modifies the running campaign!
    await driver.visit(buildDiscountCreateUrl(origin));
    await driver.exec(
      buildDomReadyWaitScript({
        selector: ".soui-form-item, input",
        textPattern: "活动名称|活动时间|添加商品",
        timeoutMs: 10_000,
      }),
      12_000,
    );
    stepsOrder.push("open_create");

    const nameRes = await markAndInput(
      driver,
      buildInputMarkerScript("activity_name", "data-eca-name"),
      windowTimes.activityName,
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

    // Select 不限量 + 不限购 and STRICTLY verify checked radio state.
    for (const label of ["不限量", "不限购"]) {
      const radioRes = await driver.exec(
        `(() => {
          const target = ${JSON.stringify(label)};
          const matchesRadioLabel = (rawText, lbl) => {
            const t = String(rawText || "").replace(/\\s+/g, " ").trim();
            if (t === lbl) return true;
            if (lbl === "不限量") return /^不限量/.test(t);
            if (lbl === "限量") return /^限量(?!.*不限量)/.test(t);
            if (lbl === "不限购") return /^不限购/.test(t);
            if (lbl === "限购") return /^限购(?!.*不限购)/.test(t);
            return false;
          };
          const el = Array.from(document.querySelectorAll(".soui-radio-wrapper, label, [role='radio']")).find((n) => matchesRadioLabel(n.textContent, target));
          if (!el) return { ok: false, reason: "radio_not_found" };
          const alreadyChecked =
            el.classList.contains("soui-radio-wrapper-checked")
            || el.getAttribute("aria-checked") === "true"
            || Boolean(el.querySelector && el.querySelector("input[type='radio']:checked"));
          if (alreadyChecked) return { ok: true, alreadyChecked: true };
          const ind = el.querySelector ? el.querySelector(".soui-radio-indicator-wrapper, .soui-radio-indicator, span") : null;
          const ir = ind && ind.getBoundingClientRect ? ind.getBoundingClientRect() : null;
          if (ir && ir.width > 0 && ir.height > 0) {
            return { ok: true, x: ir.left + ir.width / 2, y: ir.top + ir.height / 2 };
          }
          const rect = el.getBoundingClientRect();
          return { ok: true, x: rect.left + Math.min(20, rect.width / 2), y: rect.top + rect.height / 2 };
        })()`,
        15_000,
      );
      if (!radioRes?.ok || (radioRes.alreadyChecked !== true && (typeof radioRes.x !== "number" || typeof radioRes.y !== "number"))) {
        return {
          proposalId: payload.proposalId,
          storeId: payload.storeId,
          actionMode: payload.actionMode,
          status: "failed",
          dryRun: payload.dryRun,
          needsHuman: false,
          submitClickCount: 0,
          stepsOrder,
          errorCode: "unlimited_radio_not_checked",
          errorDetail: `未找到「${label}」单选框。`,
        };
      }
      if (radioRes.alreadyChecked !== true && typeof radioRes.x === "number" && typeof radioRes.y === "number") {
        await driver.clickViewportCss(radioRes.x, radioRes.y);
      }
      const checkedRes = await driver.exec(
        `(() => {
          const target = ${JSON.stringify(label)};
          const matchesRadioLabel = (rawText, lbl) => {
            const t = String(rawText || "").replace(/\\s+/g, " ").trim();
            if (t === lbl) return true;
            if (lbl === "不限量") return /^不限量/.test(t);
            if (lbl === "限量") return /^限量(?!.*不限量)/.test(t);
            if (lbl === "不限购") return /^不限购/.test(t);
            if (lbl === "限购") return /^限购(?!.*不限购)/.test(t);
            return false;
          };
          const checkedNodes = Array.from(document.querySelectorAll(".soui-radio-wrapper-checked, [role='radio'][aria-checked='true']"));
          if (checkedNodes.some((n) => matchesRadioLabel(n.textContent, target))) {
            return { checked: true };
          }
          const checkedInputs = Array.from(document.querySelectorAll("input[type='radio']:checked"));
          if (checkedInputs.some((inp) => matchesRadioLabel(inp.closest("label") && inp.closest("label").textContent, target))) {
            return { checked: true };
          }
          return { checked: false };
        })()`,
        10_000,
      );
      if (checkedRes?.checked !== true) {
        return {
          proposalId: payload.proposalId,
          storeId: payload.storeId,
          actionMode: payload.actionMode,
          status: "failed",
          dryRun: payload.dryRun,
          needsHuman: false,
          submitClickCount: 0,
          stepsOrder,
          errorCode: "unlimited_radio_not_checked",
          errorDetail: `点击「${label}」后未检测到选中状态，已中止。`,
        };
      }
      stepsOrder.push(`select:${label}`);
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

  // Wait for visible .soui-modal add-product dialog.
  await driver.exec(
    buildDomReadyWaitScript({
      selector: ".soui-modal textarea, [role='dialog'] textarea, .modal textarea",
      timeoutMs: 8_000,
    }),
    12_000,
  );

  // Step 1 in .soui-modal: Fill SKC search textarea.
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

  // Step 2 in .soui-modal: Click 搜索 / 查询.
  const searchBtnRes = await driver.exec(
    `(() => {
      const isVisible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const modals = Array.from(document.querySelectorAll(".soui-modal, [role='dialog'], .modal")).filter(isVisible);
      const scope = modals[modals.length - 1];
      if (!scope) return { ok: false, reason: "modal_not_found" };
      const btn = Array.from(scope.querySelectorAll("button, [role='button']")).find((b) => /^(搜索|查询)$/.test(String(b.textContent || "").trim()));
      if (!btn) return { ok: false, reason: "modal_search_button_not_found" };
      const rect = btn.getBoundingClientRect();
      return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`,
    15_000,
  );
  if (!searchBtnRes?.ok || typeof searchBtnRes.x !== "number" || typeof searchBtnRes.y !== "number") {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "modal_search_button_not_found",
      errorDetail: "添加商品弹窗内未找到「搜索/查询」按钮。",
    };
  }
  await driver.clickViewportCss(searchBtnRes.x, searchBtnRes.y);
  stepsOrder.push("click_modal_search");

  // Step 3 & 4 in .soui-modal: Paginated inspection & select-all across .soui-pagination (up to 50 pages).
  const expectedSkcSet = new Set(payload.skcs);
  const accumulatedFoundSkcs = new Set<string>();
  const maxModalPages = 50;
  let lastRowSignature = "";

  for (let modalPage = 1; modalPage <= maxModalPages; modalPage += 1) {
    const pageInspectRes = await driver.exec(
      `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const isVisible = (el) => {
          if (!el || !el.getBoundingClientRect) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const getModal = () => {
          const modals = Array.from(document.querySelectorAll(".soui-modal, [role='dialog'], .modal")).filter(isVisible);
          return modals[modals.length - 1] || null;
        };
        const rowSignature = (scope) => {
          const rows = Array.from(scope.querySelectorAll("table tbody tr"));
          if (rows.length === 0) return "";
          const first = String(rows[0].innerText || "").replace(/\\s+/g, " ").trim().slice(0, 80);
          const last = String(rows[rows.length - 1].innerText || "").replace(/\\s+/g, " ").trim().slice(0, 80);
          return rows.length + "|" + first + "|" + last;
        };
        if (${modalPage} === 1) {
          const initialScope = getModal();
          if (!initialScope) return { ok: false, reason: "modal_not_found" };
          const sizeSelect = Array.from(
            initialScope.querySelectorAll(".soui-pagination-size-list .soui-select, .soui-select"),
          ).find((el) => isVisible(el) && /\\d+\\s*(?:条|items?)?\\s*\\/\\s*(?:页|page)/i.test(String(el.textContent || "")));
          if (sizeSelect) {
            const curMatch = /(\\d+)\\s*(?:条|items?)?\\s*\\/\\s*(?:页|page)/i.exec(String(sizeSelect.textContent || ""));
            const currentSize = curMatch ? Number(curMatch[1]) : 10;
            if (currentSize < 100) {
              const beforeSig = rowSignature(initialScope);
              sizeSelect.click();
              await sleep(250);
              const options = Array.from(document.querySelectorAll(".soui-select-option, [role='option'], li"))
                .map((el) => {
                  if (!isVisible(el)) return null;
                  const m = /^(\\d+)(?:\\s*(?:条|items?)?\\s*\\/\\s*(?:页|page))?$/i.exec(String(el.textContent || "").trim());
                  const size = m ? Number(m[1]) : 0;
                  return size >= 10 && size <= 200 ? { el, size } : null;
                })
                .filter(Boolean)
                .sort((a, b) => b.size - a.size);
              const best = options[0];
              if (best && best.size > currentSize) {
                best.el.click();
                const bumpDeadline = Date.now() + 3000;
                while (Date.now() < bumpDeadline) {
                  await sleep(200);
                  if (rowSignature(initialScope) !== beforeSig) break;
                }
              } else if (document.body) {
                document.body.click();
              }
            }
          }
        }
        const expected = new Set(${JSON.stringify(payload.skcs)});
        const prevSig = ${JSON.stringify(lastRowSignature)};
        const deadline = Date.now() + 8000;
        let rows = [];
        let foundSkcs = [];
        let extraSkcs = [];
        let disabledRowCount = 0;
        let sig = "";
        let scope = null;
        while (Date.now() < deadline) {
          scope = getModal();
          if (!scope) return { ok: false, reason: "modal_not_found" };
          sig = rowSignature(scope);
          if (prevSig && sig === prevSig) {
            await sleep(200);
            continue;
          }
          rows = Array.from(scope.querySelectorAll("table tbody tr"));
          const skcSet = new Set();
          disabledRowCount = 0;
          for (const tr of rows) {
            const text = String(tr.innerText || "");
            for (const skc of expected) {
              if (text.includes(skc)) skcSet.add(skc);
            }
            const m = /(s[a-z]\\d{12,25})/i.exec(text);
            if (m) skcSet.add(m[1]);
            const checkbox = tr.querySelector("input[type='checkbox']");
            if (
              (checkbox && checkbox.disabled)
              || /disabled/i.test(String(tr.className || ""))
              || /已参加|不可选|时间重叠/.test(text)
            ) {
              disabledRowCount += 1;
            }
          }
          foundSkcs = Array.from(skcSet);
          extraSkcs = foundSkcs.filter((s) => !expected.has(s));
          if (rows.length > 0 && foundSkcs.length > 0) break;
          await sleep(250);
        }
        const activeScope = scope || getModal();
        const selectAllEl = activeScope
          ? activeScope.querySelector("table thead input[type='checkbox'], table thead .soui-checkbox, thead [role='checkbox']")
          : null;
        const selectAllRect = selectAllEl
          ? (() => { const r = selectAllEl.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()
          : null;
        const pager = activeScope ? activeScope.querySelector(".soui-pagination") : null;
        let nextBtn = null;
        if (pager) {
          nextBtn = Array.from(pager.querySelectorAll(".soui-pagination-next, button[aria-label*='next' i], a[aria-label*='next' i]")).find(isVisible) || null;
          if (!nextBtn) {
            const items = Array.from(pager.querySelectorAll(".soui-pagination-item, .soui-pagination-button-item, button, a")).filter(isVisible);
            const currentIdx = items.findIndex((el) => /current|active|checked/i.test(String(el.className || "")) || el.getAttribute("aria-current") === "page");
            if (currentIdx >= 0 && items[currentIdx + 1]) nextBtn = items[currentIdx + 1];
          }
        }
        const nextDisabled = !nextBtn
          || Boolean(nextBtn.disabled)
          || nextBtn.getAttribute("aria-disabled") === "true"
          || /disabled/i.test(String(nextBtn.className || ""))
          || (nextBtn.closest && Boolean(nextBtn.closest(".soui-pagination-disabled, [aria-disabled='true']")));
        const nextPageRect = !nextDisabled && nextBtn
          ? (() => { const r = nextBtn.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()
          : null;
        return {
          ok: true,
          rowCount: rows.length,
          foundSkcs,
          extraSkcs,
          disabledRowCount,
          rowSignature: sig,
          selectAllRect,
          hasNextPage: Boolean(!nextDisabled && nextPageRect),
          nextPageRect,
        };
      })()`,
      15_000,
    );

    if (pageInspectRes?.ok !== true) {
      return {
        proposalId: payload.proposalId,
        storeId: payload.storeId,
        actionMode: payload.actionMode,
        status: "failed",
        dryRun: payload.dryRun,
        needsHuman: false,
        submitClickCount: 0,
        stepsOrder,
        errorCode: "modal_filtered_skc_mismatch",
        errorDetail: `弹窗筛选结果不可用：${asString(pageInspectRes?.reason)}`,
      };
    }
    if (Number(pageInspectRes.disabledRowCount ?? 0) > 0) {
      return {
        proposalId: payload.proposalId,
        storeId: payload.storeId,
        actionMode: payload.actionMode,
        status: "failed",
        dryRun: payload.dryRun,
        needsHuman: false,
        submitClickCount: 0,
        stepsOrder,
        errorCode: "modal_disabled_skc_rows",
        errorDetail: `添加商品弹窗存在 ${pageInspectRes.disabledRowCount} 行不可选/冲突 SKC，已中止。`,
      };
    }
    const pageExtra = Array.isArray(pageInspectRes.extraSkcs)
      ? pageInspectRes.extraSkcs.map(String)
      : [];
    if (pageExtra.length > 0) {
      return {
        proposalId: payload.proposalId,
        storeId: payload.storeId,
        actionMode: payload.actionMode,
        status: "failed",
        dryRun: payload.dryRun,
        needsHuman: false,
        submitClickCount: 0,
        stepsOrder,
        errorCode: "modal_filtered_skc_mismatch",
        errorDetail: `弹窗筛选 SKC 集合包含非预期项：extra=${pageExtra.join(",")}`,
      };
    }
    const pageFound = Array.isArray(pageInspectRes.foundSkcs)
      ? pageInspectRes.foundSkcs.map(String)
      : [];
    for (const skc of pageFound) {
      if (expectedSkcSet.has(skc)) accumulatedFoundSkcs.add(skc);
    }

    const selectAllRect = asRecord(pageInspectRes.selectAllRect);
    if (typeof selectAllRect.x !== "number" || typeof selectAllRect.y !== "number") {
      return {
        proposalId: payload.proposalId,
        storeId: payload.storeId,
        actionMode: payload.actionMode,
        status: "failed",
        dryRun: payload.dryRun,
        needsHuman: false,
        submitClickCount: 0,
        stepsOrder,
        errorCode: "modal_select_all_not_found",
        errorDetail: `添加商品弹窗第 ${modalPage} 页未找到表头全选框。`,
      };
    }
    await driver.clickViewportCss(selectAllRect.x, selectAllRect.y);
    stepsOrder.push(
      modalPage === 1 ? "click_modal_select_all" : `click_modal_select_all_page_${modalPage}`,
    );

    const hasNextPage = pageInspectRes.hasNextPage === true;
    const nextPageRect = asRecord(pageInspectRes.nextPageRect);
    if (
      accumulatedFoundSkcs.size >= payload.skcs.length
      || !hasNextPage
      || typeof nextPageRect.x !== "number"
      || typeof nextPageRect.y !== "number"
    ) {
      break;
    }
    lastRowSignature = asString(pageInspectRes.rowSignature);
    await driver.clickViewportCss(nextPageRect.x, nextPageRect.y);
    stepsOrder.push("click_modal_next_page");
  }

  const modalMissing = payload.skcs.filter((s) => !accumulatedFoundSkcs.has(s));
  if (modalMissing.length > 0) {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "modal_filtered_skc_mismatch",
      errorDetail: `弹窗筛选 SKC 集合不一致：missing=${modalMissing.join(",")}`,
    };
  }

  // Step 5 in .soui-modal: Assert 已选 N 个商品 / 500 matches payload.skcs.length.
  const selectedCheckRes = await driver.exec(
    `(() => {
      const isVisible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const modals = Array.from(document.querySelectorAll(".soui-modal, [role='dialog'], .modal")).filter(isVisible);
      const scope = modals[modals.length - 1];
      if (!scope) return { ok: false, reason: "modal_not_found" };
      const text = String(scope.innerText || "");
      const m = /已选\\s*(\\d+)\\s*个商品/.exec(text);
      const selectedCount = m ? Number(m[1]) : null;
      const confirmBtn = Array.from(scope.querySelectorAll("button")).find((b) => /确认添加|确定|全选并添加/.test(String(b.textContent || "").trim()));
      const rect = confirmBtn ? confirmBtn.getBoundingClientRect() : null;
      return {
        ok: true,
        selectedCount,
        confirmRect: rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null,
      };
    })()`,
    15_000,
  );
  if (selectedCheckRes?.selectedCount !== payload.skcs.length) {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "modal_selection_count_mismatch",
      errorDetail: `弹窗已选数量 (${String(selectedCheckRes?.selectedCount)}) 与期望 (${payload.skcs.length}) 不一致。`,
    };
  }

  // Step 6 in .soui-modal: Click 确认添加 & wait for modal close + 已添加商品 N / 500.
  const confirmRect = asRecord(selectedCheckRes.confirmRect);
  if (typeof confirmRect.x !== "number" || typeof confirmRect.y !== "number") {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "confirm_add_button_not_found",
      errorDetail: "添加商品弹窗未找到「确认添加」按钮。",
    };
  }
  await driver.clickViewportCss(confirmRect.x, confirmRect.y);
  stepsOrder.push("confirm_add_products");

  const expectedAuditSkcs = [...new Set([...existingSkcs, ...payload.skcs])];
  const modalClosedRes = await driver.exec(
    `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const isVisible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const openModals = Array.from(document.querySelectorAll(".soui-modal, [role='dialog'], .modal")).filter(isVisible);
        const text = String((document.body && document.body.innerText) || "");
        const addedMatch = /已添加商品\\s*(\\d+)\\s*\\/\\s*500/.exec(text);
        const addedCount = addedMatch ? Number(addedMatch[1]) : null;
        if (openModals.length === 0 && (addedCount === null || addedCount >= ${expectedAuditSkcs.length})) {
          return { ok: true, addedCount };
        }
        await sleep(250);
      }
      const openModals = Array.from(document.querySelectorAll(".soui-modal, [role='dialog'], .modal")).filter(isVisible);
      const text = String((document.body && document.body.innerText) || "");
      const addedMatch = /已添加商品\\s*(\\d+)\\s*\\/\\s*500/.exec(text);
      return {
        ok: openModals.length === 0,
        openModalCount: openModals.length,
        addedCount: addedMatch ? Number(addedMatch[1]) : null,
      };
    })()`,
    12_000,
  );
  if (
    modalClosedRes?.ok !== true
    || (typeof modalClosedRes.addedCount === "number" && modalClosedRes.addedCount < expectedAuditSkcs.length)
  ) {
    return {
      proposalId: payload.proposalId,
      storeId: payload.storeId,
      actionMode: payload.actionMode,
      status: "failed",
      dryRun: payload.dryRun,
      needsHuman: false,
      submitClickCount: 0,
      stepsOrder,
      errorCode: "modal_close_or_count_failed",
      errorDetail: `确认添加后弹窗未关闭或已添加商品数量不足（added=${String(modalClosedRes?.addedCount)}, expected>=${expectedAuditSkcs.length}）。`,
    };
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

  // Bounded wait for batch drop values to populate inside SKU rows.
  await driver.exec(
    buildDomReadyWaitScript({
      selector: "table tbody tr input[placeholder='请输入'], table tbody tr",
      timeoutMs: 6_000,
    }),
    10_000,
  );

  // Pre-submit SKU table audit — strictly reads checked radios & <input>.value.
  const preSubmitRaw = await driver.exec(
    `(() => {
      const matchesRadioLabel = (rawText, lbl) => {
        const t = String(rawText || "").replace(/\\s+/g, " ").trim();
        if (t === lbl) return true;
        if (lbl === "不限量") return /^不限量/.test(t);
        if (lbl === "限量") return /^限量(?!.*不限量)/.test(t);
        if (lbl === "不限购") return /^不限购/.test(t);
        if (lbl === "限购") return /^限购(?!.*不限购)/.test(t);
        return false;
      };
      const readCheckedMode = (unlimitedLabel, limitedLabel, labelRegex) => {
        const checkedNodes = Array.from(document.querySelectorAll(".soui-radio-wrapper-checked, [role='radio'][aria-checked='true']"));
        for (const node of checkedNodes) {
          if (matchesRadioLabel(node.textContent, unlimitedLabel)) return "unlimited";
          if (matchesRadioLabel(node.textContent, limitedLabel)) return "limited";
        }
        const checkedInputs = Array.from(document.querySelectorAll("input[type='radio']:checked"));
        for (const inp of checkedInputs) {
          const txt = inp.closest("label") && inp.closest("label").textContent;
          if (matchesRadioLabel(txt, unlimitedLabel)) return "unlimited";
          if (matchesRadioLabel(txt, limitedLabel)) return "limited";
        }
        const containers = Array.from(document.querySelectorAll(".soui-form-item, .soui-descriptions-item, tr, li"));
        for (const el of containers) {
          const text = String(el.innerText || "").replace(/\\s+/g, " ").trim();
          if (!labelRegex.test(text)) continue;
          const idx = text.search(/[:：]/);
          if (idx >= 0) {
            const val = text.slice(idx + 1).trim();
            if (val.includes(unlimitedLabel)) return "unlimited";
            if (val.includes(limitedLabel)) return "limited";
          }
        }
        return "unknown";
      };
      const stockMode = readCheckedMode("不限量", "限量", /活动库存|库存设置/);
      const purchaseLimitMode = readCheckedMode("不限购", "限购", /每人限购|限购设置|限购|购买限制/);
      let currentSkc = "";
      const rows = Array.from(document.querySelectorAll("table tbody tr")).map((tr) => {
        const text = String(tr.innerText || "").replace(/\\s+/g, " ").trim();
        if (!text) return null;
        const skcMatch = /(s[a-z]\\d{12,25})/i.exec(text);
        if (skcMatch) currentSkc = skcMatch[1];
        const skuMatch = /(I[a-z0-9]{10,24}|\\b\\d{10,16}-\\d{2}\\b)/i.exec(text.replace(currentSkc || "", ""));
        const cellPrices = (text.match(/(?:USD|\\$)\\s*\\d+(?:\\.\\d{1,2})?/gi) || []).map((p) => Number(p.replace(/[^0-9.]/g, "")));
        const inputEls = Array.from(tr.querySelectorAll("input[placeholder='请输入'], input[type='text'], input[type='number']"));
        const inputVals = inputEls
          .map((inp) => ({
            placeholder: String(inp.placeholder || ""),
            val: String(inp.value || "").replace(/(?:USD|[$,%\\s])/gi, "").trim(),
          }))
          .filter((entry) => entry.val && !Number.isNaN(Number(entry.val)));
        if (!skcMatch && (!skuMatch || (cellPrices.length === 0 && inputVals.length === 0))) return null;
        const skc = skcMatch ? skcMatch[1] : currentSkc;
        if (!skc) return null;
        const origUsd = cellPrices[0] ?? null;
        let activityUsd = cellPrices[1] ?? null;
        const dropMatch = /(\\d+(?:\\.\\d+)?)\\s*%/.exec(text);
        let dropPct = dropMatch ? Number(dropMatch[1]) : null;
        for (const iv of inputVals) {
          const n = Number(iv.val);
          if (/降幅/.test(iv.placeholder)) {
            dropPct = n;
          } else if (activityUsd === null || /活动价|价格|请输入/.test(iv.placeholder)) {
            if (origUsd !== null && n > 0 && n < origUsd) {
              activityUsd = n;
            } else if (activityUsd === null) {
              activityUsd = n;
            }
          }
        }
        return {
          skc,
          ...(skuMatch ? { sku: skuMatch[1] } : {}),
          origUsd,
          activityUsd,
          dropPct,
        };
      }).filter(Boolean);
      return { ok: true, stockMode, purchaseLimitMode, rows };
    })()`,
    30_000,
  );
  if (isCaptchaChallengeResult(preSubmitRaw)) {
    return captchaBailout(payload, "提交前核验阶段检测到安全验证。", stepsOrder, 0);
  }
  const preSubmitAudit = auditPreSubmitSkuRows(
    parseSkuAuditRows(preSubmitRaw?.rows),
    payload.skcs,
    payload.targetDropPct,
    normalizeStockMode(asString(preSubmitRaw?.stockMode)),
    normalizeStockMode(asString(preSubmitRaw?.purchaseLimitMode)),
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
      activityName: windowTimes.activityName,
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
      activityName: windowTimes.activityName,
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
      activityName: windowTimes.activityName,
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

  // Bounded in-page polling waiting for submit XHR outcome:
  // CAPTCHA, .soui-modal >=50% popup, URL/body activity_id=, redirect to /mars/tools/list, or timeout.
  const postSubmit = await driver.exec(
    `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const isVisible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const parseModal = (modalEl) => {
        const rows = [];
        const trs = Array.from(modalEl.querySelectorAll("table tbody tr"));
        for (const tr of trs) {
          const text = String(tr.innerText || "").replace(/\\s+/g, " ").trim();
          const skcMatch = /(s[a-z]\\d{12,25})/i.exec(text);
          const skuMatch = /(I[a-z0-9]{10,24}|\\b\\d{10,16}-\\d{2}\\b)/i.exec(skcMatch ? text.replace(skcMatch[1], "") : text);
          const prices = (text.match(/\\$\\s*\\d+(?:\\.\\d{1,2})?/g) || []).map((p) => Number(p.replace(/[^0-9.]/g, "")));
          const dropMatch = /(\\d+(?:\\.\\d+)?)\\s*%/.exec(text);
          if (skcMatch && (dropMatch || (prices[0] && prices[1] !== undefined))) {
            rows.push({
              skc: skcMatch[1],
              ...(skuMatch ? { sku: skuMatch[1] } : {}),
              origUsd: prices[0] ?? null,
              activityUsd: prices[1] ?? null,
              dropPct: dropMatch ? Number(dropMatch[1]) : null,
            });
          }
        }
        if (rows.length === 0) {
          const lines = String(modalEl.innerText || "").split(/\\n+/).map((l) => l.trim()).filter(Boolean);
          for (const line of lines) {
            const skcMatch = /(s[a-z]\\d{12,25})/i.exec(line);
            const dropMatch = /(\\d+(?:\\.\\d+)?)\\s*%/.exec(line);
            if (!skcMatch || !dropMatch) continue;
            const skuMatch = /(I[a-z0-9]{10,24}|\\b\\d{10,16}-\\d{2}\\b)/i.exec(line.replace(skcMatch[1], ""));
            rows.push({
              skc: skcMatch[1],
              ...(skuMatch ? { sku: skuMatch[1] } : {}),
              dropPct: Number(dropMatch[1]),
            });
          }
        }
        const confirmBtn = Array.from(modalEl.querySelectorAll("button")).find((b) => /继续提交/.test(String(b.textContent || "").trim()));
        const cancelBtn = Array.from(modalEl.querySelectorAll("button")).find((b) => /取消/.test(String(b.textContent || "").trim()));
        return {
          modalRows: rows,
          confirmRect: confirmBtn ? (() => { const r = confirmBtn.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })() : null,
          cancelRect: cancelBtn ? (() => { const r = cancelBtn.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })() : null,
        };
      };
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        const bodyText = String((document.body && document.body.innerText) || "");
        const href = String(location.href || "");
        const captcha = /请完成安全验证|拖动滑块|滑动验证|图形验证码|形状点选|拼图|旋转/.test(bodyText);
        if (captcha) {
          return { ok: true, blockedCaptcha: true, hasHighDropModal: false, modalRows: [], activityId: null };
        }
        const modalEl = Array.from(document.querySelectorAll(".soui-modal, [role='dialog'], .modal")).find(
          (m) => isVisible(m) && /请检查skc活动价格降幅|是否继续提交/.test(String(m.innerText || "")),
        );
        if (modalEl) {
          const parsed = parseModal(modalEl);
          return {
            ok: true,
            blockedCaptcha: false,
            hasHighDropModal: true,
            ...parsed,
            activityId: null,
          };
        }
        const idMatch = /activity_id=(\\d{7,12})/.exec(href) || /活动\\s*ID[：:\\s]*(\\d{7,12})/i.exec(bodyText);
        if (idMatch) {
          return { ok: true, blockedCaptcha: false, hasHighDropModal: false, modalRows: [], activityId: idMatch[1] };
        }
        if (/#\\/mars\\/tools\\/list/.test(href) && !/activity\\/(?:create|edit)/.test(href)) {
          return { ok: true, blockedCaptcha: false, hasHighDropModal: false, modalRows: [], activityId: null, redirectedToList: true };
        }
        await sleep(300);
      }
      return { ok: true, blockedCaptcha: false, hasHighDropModal: false, modalRows: [], activityId: null };
    })()`,
    20_000,
  );

  if (isCaptchaChallengeResult(postSubmit)) {
    return captchaBailout(payload, "提交后遇到图形验证码或安全验证，未重复提交。", stepsOrder, submitClickCount);
  }

  let modalAudit: MarketingExecuteDiscountJobResult["modalAudit"];
  let resolvedActivityId = asString(postSubmit?.activityId) || payload.targetActivityId || null;

  if (postSubmit?.hasHighDropModal === true) {
    const modalRows = parseModalDropRows(postSubmit.modalRows);
    const modalValidation = validateModalDropRows(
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
        activityName: windowTimes.activityName,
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
        `(async () => {
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const deadline = Date.now() + 10000;
          while (Date.now() < deadline) {
            const href = String(location.href || "");
            const bodyText = String((document.body && document.body.innerText) || "");
            const idMatch = /activity_id=(\\d{7,12})/.exec(href) || /活动\\s*ID[：:\\s]*(\\d{7,12})/i.exec(bodyText);
            if (idMatch) return { activityId: idMatch[1] };
            if (/#\\/mars\\/tools\\/list/.test(href) && !/activity\\/(?:create|edit)/.test(href)) {
              return { activityId: null, redirectedToList: true };
            }
            await sleep(300);
          }
          return { activityId: null };
        })()`,
        15_000,
      );
      resolvedActivityId = asString(afterModal?.activityId) || resolvedActivityId;
    }
  }

  // If submit response was ambiguous (no Activity ID yet), verify READ-ONLY on list page.
  // NEVER double-click `提交`!
  if (!resolvedActivityId) {
    stepsOrder.push("ambiguous_submit_readonly_list_lookup");
    await driver.visit(buildDiscountListUrl(origin));
    const reloadRes = await driver.exec(buildListReloadIfSpinnerScript(), 15_000);
    if (reloadRes?.reloaded === true) {
      await driver.exec(
        buildDomReadyWaitScript({
          selector: "table, .soui-table, [role='table']",
          timeoutMs: 12_000,
        }),
        15_000,
      );
    }
    const listLookup = await driver.exec(buildDiscountListScrapeScript(), 60_000);
    const match = (Array.isArray(listLookup?.items) ? listLookup.items.map(asRecord) : []).find(
      (item) =>
        asString(item.name) === windowTimes.activityName
        || asString(item.name).includes(windowTimes.activityName)
        || asString(item.name) === payload.activityName
        || asString(item.name).includes(payload.activityName),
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
      activityName: windowTimes.activityName,
      submitClickCount,
      stepsOrder,
      preSubmitAudit,
      ...(modalAudit ? { modalAudit } : {}),
      errorCode: "activity_id_unresolved",
      errorDetail: "提交结果不明确且列表页未检索到对应活动名称，已禁止重复提交，请人工只读核实。",
    };
  }

  // Mandatory detail-page read-back verification (paginated).
  const detailUrl = buildDiscountDetailUrl(origin, resolvedActivityId);
  await driver.visit(detailUrl);
  await driver.exec(
    buildDomReadyWaitScript({
      selector: "table, .soui-table, [role='table']",
      textPattern: "活动库存|活动状态|限购|商品",
      timeoutMs: 10_000,
    }),
    12_000,
  );
  stepsOrder.push(`readback_detail:${resolvedActivityId}`);
  const detail = await driver.exec(buildDiscountDetailScrapeScript(), 60_000);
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
  const detailSkcNames = [
    ...new Set([
      ...(Array.isArray(detail?.skcNames)
        ? detail.skcNames.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : []),
      ...detailRows.map((r) => r.skc),
    ]),
  ];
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
    skcNames: detailSkcNames,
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
    activityName: windowTimes.activityName,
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
