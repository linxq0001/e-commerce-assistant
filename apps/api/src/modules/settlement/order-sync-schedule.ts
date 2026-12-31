const dayMs = 24 * 60 * 60_000;

export const US_PACIFIC_TIMEZONE = "America/Los_Angeles";
export const CHINA_TIMEZONE = "Asia/Shanghai";

const usPacificPartsFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: US_PACIFIC_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const chinaPartsFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: CHINA_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/**
 * 每日北京时间 07:00（UTC 23:00）触发一次定时订单同步，
 * 拉取并更新截止至美国时间 T-1（对应中国时间 T-2）的数据及近 3 个月跨月签收/售后。
 */
export function latestOrderSyncSlot(now: Date): number {
  const slot = new Date(now).setUTCHours(23, 0, 0, 0);
  return slot > now.getTime() ? slot - dayMs : slot;
}

export function nextOrderSyncAt(now: Date): string {
  return new Date(latestOrderSyncSlot(now) + dayMs).toISOString();
}

/**
 * 每日北京时间 07:10（UTC 23:10）触发一次全量在架商品与每日监控指标同步，
 * 紧跟在 07:00 订单同步之后执行。
 */
export function latestProductCatalogSyncSlot(now: Date): number {
  const slot = new Date(now).setUTCHours(23, 10, 0, 0);
  return slot > now.getTime() ? slot - dayMs : slot;
}

export function nextProductCatalogSyncAt(now: Date): string {
  return new Date(latestProductCatalogSyncSlot(now) + dayMs).toISOString();
}

export function shiftUsDateKey(dateKey: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!match) return dateKey;
  const shifted = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays));
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

export function diffUsDateKeys(laterDateKey: string, earlierDateKey: string): number {
  const parse = (value: string): number | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (!match) return null;
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  };
  const later = parse(laterDateKey);
  const earlier = parse(earlierDateKey);
  if (later === null || earlier === null) return 0;
  return Math.round((later - earlier) / dayMs);
}

interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function readZonedParts(date: Date, formatter: Intl.DateTimeFormat): ZonedDateParts {
  const parts = formatter.formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const hour = pick("hour");
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: hour === 24 ? 0 : hour,
    minute: pick("minute"),
    second: pick("second"),
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function zonedDateTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
  formatter: Intl.DateTimeFormat,
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  let guess = targetAsUtc;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const actual = readZonedParts(new Date(guess), formatter);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      ms,
    );
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export function parseTimestampMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}${trimmed.length === 16 ? ":00" : ""}+08:00`
    : trimmed;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatUsPacificDateKey(raw: string | Date): string {
  const date = typeof raw === "string" ? (() => {
    const ms = parseTimestampMs(raw);
    return ms === null ? null : new Date(ms);
  })() : raw;
  if (!date || Number.isNaN(date.getTime())) return "";
  const parts = readZonedParts(date, usPacificPartsFormatter);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

export function formatUsPacificMonthKey(raw: string | Date): string {
  const dateKey = formatUsPacificDateKey(raw);
  return dateKey ? dateKey.slice(0, 7) : "";
}

export function formatUsPacificDateTime(raw: string | Date): string {
  const date = typeof raw === "string" ? (() => {
    const ms = parseTimestampMs(raw);
    return ms === null ? null : new Date(ms);
  })() : raw;
  if (!date || Number.isNaN(date.getTime())) return "";
  const parts = readZonedParts(date, usPacificPartsFormatter);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}`;
}

export function formatChinaDateTime(raw: string | Date): string {
  const date = typeof raw === "string" ? (() => {
    const ms = parseTimestampMs(raw);
    return ms === null ? null : new Date(ms);
  })() : raw;
  if (!date || Number.isNaN(date.getTime())) return "";
  const parts = readZonedParts(date, chinaPartsFormatter);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}`;
}

export function getCurrentUsPacificMonth(now: Date): string {
  return formatUsPacificMonthKey(now);
}

export function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) return monthKey;
  const baseYear = Number(match[1]);
  const baseMonth = Number(match[2]);
  const total = baseYear * 12 + (baseMonth - 1) + deltaMonths;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${year}-${pad2(month)}`;
}

export function usPacificDayStart(dateKey: string): number {
  const [year, month, day] = dateKey.split("-").map(Number);
  return zonedDateTimeToUtcMs(year!, month!, day!, 0, 0, 0, 0, usPacificPartsFormatter);
}

/**
 * 返回给定美西自然月（YYYY-MM）起点的 UTC 毫秒时间戳（即该月 1 日 00:00:00.000 美西时间）。
 */
export function getUsPacificMonthStartUtcMs(monthKey: string): number {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) return Date.now();
  return zonedDateTimeToUtcMs(
    Number(match[1]),
    Number(match[2]),
    1,
    0,
    0,
    0,
    0,
    usPacificPartsFormatter,
  );
}

/**
 * 返回美西时间 T-1（完整结束的上一自然日）的日期 YYYY-MM-DD 及其 23:59:59.999 的 UTC ISO。
 * 例：北京时间 12-30 07:00 = 美西 12-29 15:00 -> T-1 为美西 12-28（中国时间 T-2）。
 */
export function getUsPacificTMinusOneCutoff(now: Date): {
  dateKey: string;
  cutoffIso: string;
} {
  const todayParts = readZonedParts(now, usPacificPartsFormatter);
  const yesterdayUtc = new Date(Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day - 1));
  const year = yesterdayUtc.getUTCFullYear();
  const month = yesterdayUtc.getUTCMonth() + 1;
  const day = yesterdayUtc.getUTCDate();
  const cutoffMs = zonedDateTimeToUtcMs(
    year,
    month,
    day,
    23,
    59,
    59,
    999,
    usPacificPartsFormatter,
  );
  return {
    dateKey: `${year}-${pad2(month)}-${pad2(day)}`,
    cutoffIso: new Date(cutoffMs).toISOString(),
  };
}

/**
 * 返回近 3 个美西自然月（当月 + 往前 2 个月）的起始 UTC ISO，
 * 用于定时同步覆盖跨月签收时间更新与 3 个月内售后关联。
 */
export function getThreeMonthSyncWindowStartIso(now: Date): string {
  const currentMonth = getCurrentUsPacificMonth(now);
  const startMonth = shiftMonthKey(currentMonth, -2);
  return new Date(getUsPacificMonthStartUtcMs(startMonth)).toISOString();
}
