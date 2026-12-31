import type {
  DiscountSkuAuditRow,
  MarketingCampaignStatus,
  MarketingStockMode,
} from "@commerce/contracts";

export const DEFAULT_SELLERHUB_ORIGIN = "https://sellerhub.shein.com";
export const SHEIN_LA_TIMEZONE = "America/Los_Angeles";
export const HIGH_DROP_MODAL_TOLERANCE_PCT = 0.5;

export function resolveSellerHubOrigin(rawUrl: string | undefined): string {
  const candidate = (rawUrl ?? "").trim();
  if (!candidate) return DEFAULT_SELLERHUB_ORIGIN;
  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase();
    if (host.includes("sellerhub.shein.com")) {
      return "https://sellerhub.shein.com";
    }
    if (host.includes("geiwohuo.com")) {
      return `${parsed.protocol}//${parsed.host}`;
    }
    return DEFAULT_SELLERHUB_ORIGIN;
  } catch {
    return DEFAULT_SELLERHUB_ORIGIN;
  }
}

export function buildDiscountListUrl(origin: string): string {
  return `${resolveSellerHubOrigin(origin)}/#/mars/tools/list/1/0`;
}

export function buildDiscountCreateUrl(origin: string): string {
  return `${resolveSellerHubOrigin(origin)}/#/mars/tools/activity/create?tool_id=30`;
}

export function buildDiscountEditUrl(origin: string, activityId: string): string {
  return `${resolveSellerHubOrigin(origin)}/#/mars/tools/activity/edit?tool_id=30&activity_id=${encodeURIComponent(activityId)}&fallbackMenu=%2Fmars%2Ftools%2Flist`;
}

export function buildDiscountDetailUrl(origin: string, activityId: string): string {
  return `${resolveSellerHubOrigin(origin)}/#/mars/tools/activity/detail?tool_id=30&activity_id=${encodeURIComponent(activityId)}&fallbackMenu=%2Fmars%2Ftools%2Flist`;
}

export function buildPlatformCampaignListUrl(origin: string): string {
  return `${resolveSellerHubOrigin(origin)}/#/mbrs/marketing/activity/list`;
}

export function buildPlatformCampaignHostingUrl(origin: string): string {
  return `${resolveSellerHubOrigin(origin)}/#/mbrs/marketing/activity/hosting`;
}

export interface LaDateTimeParts {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
  formatted: string;
}

export function formatLaDateTime(date: Date): LaDateTimeParts {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: SHEIN_LA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const year = pick("year");
  const month = pick("month");
  const day = pick("day");
  const rawHour = pick("hour");
  const hour = rawHour === "24" ? "00" : rawHour;
  const minute = pick("minute");
  const second = pick("second");
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    formatted: `${year}/${month}/${day} ${hour}:${minute}:${second}`,
  };
}

/**
 * Parses a SellerHub `America/Los_Angeles` datetime string (`YYYY/MM/DD HH:mm:ss`
 * or `YYYY-MM-DD HH:mm:ss`) into an ISO UTC timestamp. Uses UTC-8 offset for standard
 * SellerHub display (`UTC-8`) while honoring explicit offsets when present.
 */
export function parseLaDateTimeToIso(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  if (/[zZ]|[+-]\d{2}:\d{2}$/.test(text)) {
    const ms = Date.parse(text);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const match = /^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(text);
  if (!match) {
    const ms = Date.parse(text);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const [, y, m, d, hh, mm, ss = "00"] = match;
  // SellerHub displays America/Los_Angeles standard time (UTC-8).
  const isoWithOffset = `${y}-${m}-${d}T${hh}:${mm}:${ss}-08:00`;
  const ms = Date.parse(isoWithOffset);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function normalizeCampaignStatus(raw: string | undefined): MarketingCampaignStatus {
  const text = (raw ?? "").trim().toLowerCase();
  if (/开启|进行中|active|ongoing/.test(text)) return "active";
  if (/待生效|未开始|pending|upcoming|scheduled/.test(text)) return "pending";
  if (/已终止|已停用|terminated|stopped/.test(text)) return "terminated";
  if (/已结束|结束|ended|expired/.test(text)) return "ended";
  return "unknown";
}

export function normalizeStockMode(raw: string | undefined): MarketingStockMode {
  const text = (raw ?? "").trim().toLowerCase();
  if (/不限|unlimited/.test(text)) return "unlimited";
  if (/限量|限购|limited/.test(text)) return "limited";
  return "unknown";
}

export function isCaptchaChallengeResult(payload: Record<string, unknown> | undefined): boolean {
  if (!payload) return false;
  if (payload.blockedCaptcha === true || payload.code === "blocked_captcha") return true;
  const text = `${String(payload.reason ?? "")} ${String(payload.errorDetail ?? "")} ${String(payload.title ?? "")}`;
  return /请完成安全验证|拖动滑块|滑动验证|图形验证码|形状点选|拼图|旋转|二次验证|captcha|nc_wrapper/i.test(
    text,
  );
}

export interface DropValidationResult {
  passed: boolean;
  minDropPct: number | null;
  maxDropPct: number | null;
  mismatches: string[];
}

export function validateDropRowsWithinTolerance(
  rows: readonly DiscountSkuAuditRow[],
  targetDropPct: number,
  tolerancePct = HIGH_DROP_MODAL_TOLERANCE_PCT,
): DropValidationResult {
  if (rows.length === 0) {
    return {
      passed: false,
      minDropPct: null,
      maxDropPct: null,
      mismatches: ["no_sku_rows_found"],
    };
  }
  let minDropPct = Infinity;
  let maxDropPct = -Infinity;
  const mismatches: string[] = [];

  for (const row of rows) {
    if (!Number.isFinite(row.dropPct)) {
      mismatches.push(`${row.skc}/${row.sku ?? "?"}:invalid_drop`);
      continue;
    }
    minDropPct = Math.min(minDropPct, row.dropPct);
    maxDropPct = Math.max(maxDropPct, row.dropPct);
    if (Math.abs(row.dropPct - targetDropPct) > tolerancePct + 1e-9) {
      mismatches.push(
        `${row.skc}/${row.sku ?? "?"}:drop=${row.dropPct.toFixed(2)}% expected=${targetDropPct}% (±${tolerancePct}%)`,
      );
    }
  }

  return {
    passed: mismatches.length === 0,
    minDropPct: Number.isFinite(minDropPct) ? Math.round(minDropPct * 100) / 100 : null,
    maxDropPct: Number.isFinite(maxDropPct) ? Math.round(maxDropPct * 100) / 100 : null,
    mismatches,
  };
}

export function validateHighDropModalRows(
  rows: readonly DiscountSkuAuditRow[],
  targetDropPct: number,
  tolerancePct = HIGH_DROP_MODAL_TOLERANCE_PCT,
): DropValidationResult {
  return validateDropRowsWithinTolerance(rows, targetDropPct, tolerancePct);
}

export function auditPreSubmitSkuRows(
  rows: readonly DiscountSkuAuditRow[],
  expectedSkcs: readonly string[],
  targetDropPct: number,
  stockMode: MarketingStockMode,
  purchaseLimitMode: MarketingStockMode,
  tolerancePct = HIGH_DROP_MODAL_TOLERANCE_PCT,
): {
  passed: boolean;
  skcCount: number;
  skuCount: number;
  minDropPct: number | null;
  maxDropPct: number | null;
  mismatches: string[];
  rows: DiscountSkuAuditRow[];
} {
  const dropCheck = validateDropRowsWithinTolerance(rows, targetDropPct, tolerancePct);
  const mismatches = [...dropCheck.mismatches];
  const seenSkcs = new Set(rows.map((r) => r.skc));
  const missingSkcs = expectedSkcs.filter((skc) => !seenSkcs.has(skc));
  if (missingSkcs.length > 0) {
    mismatches.push(`missing_skcs:${missingSkcs.join(",")}`);
  }
  if (stockMode !== "unlimited") {
    mismatches.push(`stock_mode_not_unlimited:${stockMode}`);
  }
  if (purchaseLimitMode !== "unlimited") {
    mismatches.push(`purchase_limit_mode_not_unlimited:${purchaseLimitMode}`);
  }
  return {
    passed: mismatches.length === 0,
    skcCount: seenSkcs.size,
    skuCount: rows.length,
    minDropPct: dropCheck.minDropPct,
    maxDropPct: dropCheck.maxDropPct,
    mismatches,
    rows: [...rows],
  };
}

export function verifyDetailReadbackRows(
  rows: readonly DiscountSkuAuditRow[],
  expectedSkcs: readonly string[],
  targetDropPct: number,
  tolerancePct = HIGH_DROP_MODAL_TOLERANCE_PCT,
): {
  verified: boolean;
  expectedSkcCount: number;
  verifiedSkcCount: number;
  missingSkcs: string[];
  mismatchedSkcs: string[];
} {
  const bySkc = new Map<string, DiscountSkuAuditRow[]>();
  for (const row of rows) {
    const list = bySkc.get(row.skc) ?? [];
    list.push(row);
    bySkc.set(row.skc, list);
  }
  const missingSkcs: string[] = [];
  const mismatchedSkcs: string[] = [];
  let verifiedSkcCount = 0;

  for (const skc of expectedSkcs) {
    const skcRows = bySkc.get(skc);
    if (!skcRows || skcRows.length === 0) {
      missingSkcs.push(skc);
      continue;
    }
    const ok = skcRows.every((r) => Math.abs(r.dropPct - targetDropPct) <= tolerancePct + 1e-9);
    if (ok) {
      verifiedSkcCount += 1;
    } else {
      mismatchedSkcs.push(skc);
    }
  }

  return {
    verified: missingSkcs.length === 0 && mismatchedSkcs.length === 0,
    expectedSkcCount: expectedSkcs.length,
    verifiedSkcCount,
    missingSkcs,
    mismatchedSkcs,
  };
}

export function buildCaptchaProbeScript(): string {
  return `(() => {
    const text = String((document.body && document.body.innerText) || "");
    const captchaPattern = /请完成安全验证|拖动滑块|滑动验证|图形验证码|形状点选|拼图|旋转|二次验证|短信验证码|手机验证/;
    const el = document.querySelector("[class*='captcha' i], [id*='captcha' i], [class*='nc_wrapper' i], iframe[src*='captcha' i]");
    const visible = el && el.getBoundingClientRect ? el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 : false;
    const isLogin = /#\\/login\\b|passport/i.test(String(location.href || "")) || (/账号登录|扫码登录/.test(text) && !/限时折扣|营销工具|活动管理/.test(text));
    return {
      href: location.href,
      title: document.title,
      blockedCaptcha: Boolean(visible || captchaPattern.test(text)),
      needsLogin: isLogin,
    };
  })()`;
}

/**
 * Checks whether SellerHub's `#/mars/tools/list/1/0` SPA view is stuck on an
 * empty loading spinner after a hash change, and triggers `location.reload()`
 * inside the page runtime (never via unsupported `ziniao-cli page reload`).
 */
export function buildListReloadIfSpinnerScript(): string {
  return `(async () => {
    const hasTable = Boolean(document.querySelector("table, .soui-table, [role='table'], [class*='activity-list']"));
    const bodyText = String((document.body && document.body.innerText) || "").trim();
    const hasSpinner = Boolean(document.querySelector("[class*='spin' i], [class*='loading' i]"));
    const stuckEmpty = !hasTable && (hasSpinner || bodyText.length < 80 || /加载中|loading/i.test(bodyText));
    if (stuckEmpty) {
      location.reload();
      return { reloaded: true, href: location.href };
    }
    return { reloaded: false, href: location.href };
  })()`;
}

/**
 * Builds a script to scroll an SOUI time-picker column with `scrollBehavior = "auto"`
 * (avoiding smooth-scroll lag), locate the exact target two-digit `SPAN`, verify
 * `hitText`, and return its viewport CSS center coordinates for `page click`.
 */
export function buildSouiTimeColumnTargetScript(
  columnIndex: 0 | 1 | 2,
  expectedTwoDigit: string,
): string {
  const safeValue = JSON.stringify(expectedTwoDigit.padStart(2, "0"));
  return `(() => {
    const lists = Array.from(document.querySelectorAll(".soui-time-list, [class*='time-picker'] ul, [class*='time'] [role='listbox'], [class*='date-picker'] [class*='time'] ul"));
    const list = lists[${columnIndex}];
    if (!list) return { ok: false, reason: "time_list_not_found", columnIndex: ${columnIndex} };
    list.style.scrollBehavior = "auto";
    const target = ${safeValue};
    const items = Array.from(list.querySelectorAll("span, li")).filter((el) => String(el.textContent || "").trim() === target);
    const el = items[0];
    if (!el) return { ok: false, reason: "time_value_not_found", expected: target };
    const listRect = list.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    if (listRect.height > 0) {
      list.scrollTop = Math.max(0, el.offsetTop - listRect.height / 2 + elRect.height / 2);
    }
    const afterRect = el.getBoundingClientRect();
    const cx = afterRect.left + afterRect.width / 2;
    const cy = afterRect.top + afterRect.height / 2;
    const hitEl = document.elementFromPoint(cx, cy);
    const hitText = String((hitEl && hitEl.textContent) || el.textContent || "").trim();
    return {
      ok: hitText === target,
      expected: target,
      hitText,
      x: cx,
      y: cy,
    };
  })()`;
}
