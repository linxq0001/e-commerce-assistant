import type {
  MarketingInspectJobResult,
  ScrapedDiscountCampaign,
  ScrapedDiscountCampaignSkc,
  ScrapedPlatformCampaign,
} from "@commerce/contracts";
import type { ZiniaoPageDriver } from "../types.js";
import {
  buildCaptchaProbeScript,
  buildDiscountDetailUrl,
  buildDiscountListUrl,
  buildDomReadyWaitScript,
  buildListReloadIfSpinnerScript,
  buildPlatformCampaignHostingUrl,
  buildPlatformCampaignListUrl,
  isCaptchaChallengeResult,
  normalizeCampaignStatus,
  normalizeStockMode,
  parseLaDateTimeToIso,
  resolveSellerHubOrigin,
  SOUI_PAGINATION_HELPER_JS,
} from "./shein-marketing-common.js";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : String(value).trim();
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const cleaned = value.replace(/[$,¥%\s]/g, "");
    if (!cleaned) return null;
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function buildDiscountListScrapeScript(): string {
  return `(async () => {
    ${SOUI_PAGINATION_HELPER_JS}
    const rowSelector = "table tbody tr, [class*='table-row']";
    await ecaTryBumpPageSize(rowSelector);
    const byId = new Map();
    const maxPages = 50;
    const extractActivityId = (row, text) => {
      const linkEl = row.querySelector("a[href*='activity_id']");
      if (linkEl) {
        const href = String(linkEl.getAttribute("href") || linkEl.href || "");
        const hrefMatch = /activity_id=(\\d+)/.exec(href);
        if (hrefMatch) return { id: hrefMatch[1], linkEl };
      }
      const labelMatch = /活动\\s*ID\\s*[:：]\\s*(\\d{7,12})/i.exec(text);
      if (labelMatch) return { id: labelMatch[1], linkEl };
      const cells = Array.from(row.querySelectorAll("td"));
      for (const cell of cells) {
        const cleaned = String(cell.innerText || "").replace(/#GS\\d+#/gi, " ").replace(/\\s+/g, " ").trim();
        if (/^\\d{7,12}$/.test(cleaned)) {
          return { id: cleaned, linkEl };
        }
      }
      const stripped = text.replace(/#GS\\d+#/gi, " ").replace(/GS\\d+/gi, " ");
      const fallbackMatch = /(?:^|[^A-Za-z0-9#])(\\d{7,12})(?:$|[^A-Za-z0-9])/.exec(stripped);
      return fallbackMatch ? { id: fallbackMatch[1], linkEl } : { id: "", linkEl };
    };
    const extractName = (row, fallbackText) => {
      const cells = Array.from(row.querySelectorAll("td"));
      const tagged = cells.find((c) => /#限时折扣#|#GS\\d+#/i.test(String(c.innerText || "")));
      if (tagged) return String(tagged.innerText || "").replace(/\\s+/g, " ").trim();
      const firstCell = cells[0];
      return String((firstCell && firstCell.innerText) || fallbackText.slice(0, 80)).replace(/\\s+/g, " ").trim();
    };
    const readCurrentPage = () => {
      const rows = Array.from(document.querySelectorAll(rowSelector));
      for (const row of rows) {
        const text = String(row.innerText || "").replace(/\\s+/g, " ").trim();
        if (!text) continue;
        const { id: activityId, linkEl } = extractActivityId(row, text);
        if (!activityId) continue;
        const statusMatch = /(开启|进行中|待生效|未开始|已结束|已终止)/.exec(text);
        const dropMatch = /(\\d+(?:\\.\\d+)?)\\s*%/.exec(text);
        const stockMode = /不限量/.test(text) ? "unlimited" : /限量/.test(text) ? "limited" : "unknown";
        const purchaseLimitMode = /不限购/.test(text) ? "unlimited" : /限购/.test(text) ? "limited" : "unknown";
        const dateMatches = text.match(/\\d{4}[-/]\\d{2}[-/]\\d{2}\\s+\\d{2}:\\d{2}:\\d{2}/g) || [];
        byId.set(activityId, {
          activityId,
          name: extractName(row, text),
          status: statusMatch ? statusMatch[1] : "unknown",
          toolId: "30",
          dropPct: dropMatch ? Number(dropMatch[1]) : null,
          stockMode,
          purchaseLimitMode,
          startText: dateMatches[0] || "",
          endText: dateMatches[1] || "",
          detailUrl: linkEl ? String(linkEl.href || linkEl.getAttribute("href") || "") : "",
        });
      }
    };
    for (let page = 1; page <= maxPages; page += 1) {
      readCurrentPage();
      const moved = await ecaClickNextPage(rowSelector);
      if (!moved) break;
    }
    return { ok: true, href: location.href, items: Array.from(byId.values()) };
  })()`;
}

export function buildDiscountDetailScrapeScript(): string {
  return `(async () => {
    ${SOUI_PAGINATION_HELPER_JS}
    const readLabeledValue = (labelPattern) => {
      const containers = Array.from(
        document.querySelectorAll(".soui-form-item, .soui-descriptions-item, tr, li, [class*='detail-item'], [class*='info-item']"),
      );
      for (const el of containers) {
        const text = String(el.innerText || "").replace(/\\s+/g, " ").trim();
        if (!text || !labelPattern.test(text)) continue;
        const idx = text.search(/[:：]/);
        if (idx >= 0) {
          const val = text.slice(idx + 1).trim();
          if (val) return val;
        }
        const labelEl = el.querySelector(".soui-form-label, .soui-descriptions-item-label, th, label");
        if (labelEl) {
          const after = text.replace(String(labelEl.innerText || "").replace(/\\s+/g, " ").trim(), "").trim();
          if (after) return after;
        }
      }
      return "";
    };
    const bodyText = String((document.body && document.body.innerText) || "");
    const statusLabelVal = readLabeledValue(/活动状态/) || bodyText;
    const statusMatch = /(开启|进行中|待生效|未开始|已结束|已终止)/.exec(statusLabelVal);
    const stockRaw =
      readLabeledValue(/活动库存|库存设置/)
      || (/(?:活动库存|库存设置)\\s*[:：]\\s*(不限量|限量)/.exec(bodyText) || [])[1]
      || "";
    const limitRaw =
      readLabeledValue(/每人限购|限购设置|限购|购买限制/)
      || (/(?:每人限购|限购设置|限购|购买限制)\\s*[:：]\\s*(不限购|限购)/.exec(bodyText) || [])[1]
      || "";
    const stockMode = /不限量/.test(stockRaw) ? "unlimited" : /限量/.test(stockRaw) ? "limited" : "unknown";
    const purchaseLimitMode = /不限购/.test(limitRaw) ? "unlimited" : /限购/.test(limitRaw) ? "limited" : "unknown";
    const dateMatches = bodyText.match(/\\d{4}[-/]\\d{2}[-/]\\d{2}\\s+\\d{2}:\\d{2}:\\d{2}/g) || [];
    const rowSelector = "table tbody tr, [class*='table-row']";
    await ecaTryBumpPageSize(rowSelector);
    const skcDetails = [];
    const seenRowKeys = new Set();
    const skcNameSet = new Set();
    const maxPages = 50;
    const readPage = () => {
      const rows = Array.from(document.querySelectorAll(rowSelector));
      for (const row of rows) {
        const text = String(row.innerText || "").replace(/\\s+/g, " ").trim();
        const skcMatch = /(s[a-z]\\d{12,25})/i.exec(text);
        if (!skcMatch) continue;
        const skc = skcMatch[1];
        const skuMatch = /(I[a-z0-9]{10,24}|\\b\\d{10,16}-\\d{2}\\b)/i.exec(text.replace(skc, ""));
        const sku = skuMatch ? skuMatch[1] : "";
        const rowKey = skc + "::" + (sku || text.slice(0, 60));
        if (seenRowKeys.has(rowKey)) continue;
        seenRowKeys.add(rowKey);
        skcNameSet.add(skc);
        const spuMatch = /([a-z]\\d{12,20})/i.exec(text.replace(skc, ""));
        const prices = (text.match(/\\$\\s*\\d+(?:\\.\\d{1,2})?/g) || []).map((p) => Number(p.replace(/[^0-9.]/g, "")));
        const dropMatch = /(\\d+(?:\\.\\d+)?)\\s*%/.exec(text);
        skcDetails.push({
          skc,
          ...(sku ? { sku } : {}),
          spu: spuMatch ? spuMatch[1] : undefined,
          origUsd: prices[0] ?? null,
          activityUsd: prices[1] ?? null,
          dropPct: dropMatch ? Number(dropMatch[1]) : null,
        });
      }
    };
    for (let page = 1; page <= maxPages; page += 1) {
      readPage();
      const moved = await ecaClickNextPage(rowSelector);
      if (!moved) break;
    }
    return {
      ok: true,
      href: location.href,
      status: statusMatch ? statusMatch[1] : "unknown",
      stockMode,
      purchaseLimitMode,
      startText: dateMatches[0] || "",
      endText: dateMatches[1] || "",
      skcNames: Array.from(skcNameSet),
      skcDetails,
    };
  })()`;
}

export function buildPlatformCampaignScrapeScript(defaultStatus: "hosted" | "available"): string {
  return `(() => {
    const rows = Array.from(document.querySelectorAll("table tbody tr, [class*='activity-card'], [class*='campaign-card']"));
    const items = [];
    for (const row of rows) {
      const text = String(row.innerText || "").replace(/\\s+/g, " ").trim();
      if (!text) continue;
      const idMatch = /(\\d{5,10})/.exec(text);
      if (!idMatch) continue;
      const ratioMatch = /(\\d+)\\s*\\/\\s*(\\d+)/.exec(text);
      const isHosted = /托管中|已托管|已报名|hosted/i.test(text) || "${defaultStatus}" === "hosted";
      const isCoupon = /优惠券|coupon|满减/i.test(text);
      const isMerchant100 = /100%\\s*承担|商家承担\\s*100%|全额承担/.test(text);
      const stacks = /可叠加|叠加/.test(text);
      const nonCancel = /不可撤销|不可退出|无法取消/.test(text);
      items.push({
        campaignId: idMatch[1],
        name: text.slice(0, 120),
        campaignType: isCoupon ? "platform_coupon" : /爆品|新品|大促/.test(text) ? "platform_activity" : "unknown",
        status: isHosted ? "hosted" : "available",
        hostedCount: isHosted && ratioMatch ? Number(ratioMatch[1]) : null,
        eligibleCount: ratioMatch ? Number(ratioMatch[2]) : null,
        merchantFundedPct: isMerchant100 ? 100 : null,
        stacksWithLimitedDiscount: stacks,
        nonCancellable: nonCancel,
      });
    }
    return { ok: true, href: location.href, items };
  })()`;
}

function normalizeScrapedCampaign(
  raw: Record<string, unknown>,
  detail: Record<string, unknown> | undefined,
  origin: string,
): ScrapedDiscountCampaign | null {
  const activityId = asString(raw.activityId);
  if (!activityId) return null;
  const rawDetails = Array.isArray(detail?.skcDetails)
    ? detail.skcDetails
    : Array.isArray(raw.skcDetails)
      ? raw.skcDetails
      : [];
  const skcDetails: ScrapedDiscountCampaignSkc[] = rawDetails
    .map(asRecord)
    .flatMap((entry) => {
      const skc = asString(entry.skc);
      if (!skc) return [];
      const spu = asString(entry.spu);
      const color = asString(entry.color);
      return [
        {
          skc,
          ...(spu ? { spu } : {}),
          ...(color ? { color } : {}),
          origUsd: asFiniteNumber(entry.origUsd),
          activityUsd: asFiniteNumber(entry.activityUsd),
          dropPct: asFiniteNumber(entry.dropPct),
        },
      ];
    });
  const rawSkcNames = Array.isArray(raw.skcNames)
    ? raw.skcNames.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    : [];
  const skcNames = [...new Set([...rawSkcNames, ...skcDetails.map((d) => d.skc)])];
  const dropValues = skcDetails
    .map((d) => d.dropPct)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const dropPct = asFiniteNumber(raw.dropPct) ?? (dropValues.length > 0 ? Math.round(dropValues[0]!) : null);
  const startRaw = asString(detail?.startText || detail?.startAt || raw.startText || raw.startAt);
  const endRaw = asString(detail?.endText || detail?.endAt || raw.endText || raw.endAt);
  const status = normalizeCampaignStatus(asString(detail?.status || raw.status));
  const stockMode = normalizeStockMode(asString(detail?.stockMode || raw.stockMode));
  const purchaseLimitMode = normalizeStockMode(
    asString(detail?.purchaseLimitMode || raw.purchaseLimitMode),
  );
  const detailUrl = asString(raw.detailUrl) || buildDiscountDetailUrl(origin, activityId);

  return {
    activityId,
    name: asString(raw.name) || activityId,
    status,
    toolId: asString(raw.toolId) || "30",
    dropPct,
    stockMode,
    purchaseLimitMode,
    startAt: parseLaDateTimeToIso(startRaw),
    endAt: parseLaDateTimeToIso(endRaw),
    skcCount: Math.max(asFiniteNumber(raw.skcCount) ?? 0, skcNames.length),
    skcNames,
    skcDetails,
    detailUrl,
  };
}

function normalizePlatformCampaign(
  raw: Record<string, unknown>,
  defaultStatus: "hosted" | "available",
): ScrapedPlatformCampaign | null {
  const campaignId = asString(raw.campaignId);
  if (!campaignId) return null;
  const rawStatus = asString(raw.status);
  const status =
    rawStatus === "hosted" || rawStatus === "enrolled" || rawStatus === "available" || rawStatus === "ended"
      ? rawStatus
      : defaultStatus;
  return {
    campaignId,
    name: asString(raw.name) || campaignId,
    campaignType: asString(raw.campaignType) || "unknown",
    status,
    hostedCount: asFiniteNumber(raw.hostedCount),
    eligibleCount: asFiniteNumber(raw.eligibleCount),
    merchantFundedPct: asFiniteNumber(raw.merchantFundedPct),
    stacksWithLimitedDiscount: Boolean(raw.stacksWithLimitedDiscount),
    nonCancellable: Boolean(raw.nonCancellable),
    startAt: parseLaDateTimeToIso(asString(raw.startAt || raw.startText)),
    endAt: parseLaDateTimeToIso(asString(raw.endAt || raw.endText)),
    rawSummary: raw,
  };
}

export interface RunSheinMarketingInspectInput {
  storeId: string;
  externalStoreId: string;
  externalStoreName?: string;
  now?: () => Date;
}

/**
 * Strictly READ-ONLY SellerHub marketing inspection runner.
 * Visits discount list (`#/mars/tools/list/1/0`), active/pending details, and
 * platform campaign/hosting pages (`#/mbrs/marketing/activity/...`).
 * Never clicks submit or mutates any SHEIN campaign.
 */
export async function runSheinMarketingInspect(
  driver: ZiniaoPageDriver,
  input: RunSheinMarketingInspectInput,
): Promise<MarketingInspectJobResult> {
  const nowFn = input.now ?? (() => new Date());
  const ready = await driver.ensureStoreReady({
    externalStoreId: input.externalStoreId,
    storeId: input.storeId,
    ...(input.externalStoreName ? { externalStoreName: input.externalStoreName } : {}),
  });

  if (ready.blockedCaptcha) {
    return {
      storeId: input.storeId,
      externalStoreId: input.externalStoreId,
      status: "blocked_captcha",
      needsHuman: true,
      inspectedAt: nowFn().toISOString(),
      discountCampaigns: [],
      platformCampaigns: [],
      errorCode: "blocked_captcha",
      errorDetail: "needs_human: 检测到图形验证码或安全验证，已停止巡检并等待人工处理。",
    };
  }
  if (!ready.connected) {
    return {
      storeId: input.storeId,
      externalStoreId: input.externalStoreId,
      status: "needs_login",
      needsHuman: true,
      inspectedAt: nowFn().toISOString(),
      discountCampaigns: [],
      platformCampaigns: [],
      errorCode: ready.detailCode ?? "ziniao_login_required",
      errorDetail: "紫鸟店铺登录已过期，请重新登录后再执行只读巡检。",
    };
  }

  const origin = resolveSellerHubOrigin(ready.href);
  const listUrl = buildDiscountListUrl(origin);
  await driver.visit(listUrl);

  const probeAfterList = await driver.exec(buildCaptchaProbeScript(), 15_000);
  if (isCaptchaChallengeResult(probeAfterList)) {
    return {
      storeId: input.storeId,
      externalStoreId: input.externalStoreId,
      status: "blocked_captcha",
      needsHuman: true,
      origin,
      inspectedAt: nowFn().toISOString(),
      discountCampaigns: [],
      platformCampaigns: [],
      errorCode: "blocked_captcha",
      errorDetail: "needs_human: 进入限时折扣列表时遇到安全验证，已中止。",
    };
  }
  if (probeAfterList?.needsLogin === true) {
    return {
      storeId: input.storeId,
      externalStoreId: input.externalStoreId,
      status: "needs_login",
      needsHuman: true,
      origin,
      inspectedAt: nowFn().toISOString(),
      discountCampaigns: [],
      platformCampaigns: [],
      errorCode: "ziniao_login_required",
      errorDetail: "限时折扣列表页面要求重新登录。",
    };
  }

  // Wait for SPA table/spinner state after hash navigation.
  await driver.exec(
    buildDomReadyWaitScript({
      selector: "table, .soui-table, [role='table'], [class*='activity-list'], [class*='spin' i]",
      timeoutMs: 8_000,
    }),
    12_000,
  );

  // SPA quirk workaround: empty spinner on hash transition -> reload once inside page exec.
  const reloadRes = await driver.exec(buildListReloadIfSpinnerScript(), 15_000);
  if (reloadRes?.reloaded === true) {
    await driver.exec(
      buildDomReadyWaitScript({
        selector: "table, .soui-table, [role='table'], [class*='activity-list']",
        timeoutMs: 12_000,
      }),
      15_000,
    );
  }

  const listResult = await driver.exec(buildDiscountListScrapeScript(), 60_000);
  const rawCampaigns = Array.isArray(listResult?.items) ? listResult.items.map(asRecord) : [];
  const discountCampaigns: ScrapedDiscountCampaign[] = [];

  for (const rawCampaign of rawCampaigns) {
    const status = normalizeCampaignStatus(asString(rawCampaign.status));
    const activityId = asString(rawCampaign.activityId);
    let detail: Record<string, unknown> | undefined;
    if (activityId && (status === "active" || status === "pending")) {
      await driver.visit(buildDiscountDetailUrl(origin, activityId));
      await driver.exec(
        buildDomReadyWaitScript({
          selector: "table, .soui-table, [role='table']",
          textPattern: "活动库存|活动状态|限购|商品",
          timeoutMs: 10_000,
        }),
        12_000,
      );
      const detailProbe = await driver.exec(buildCaptchaProbeScript(), 15_000);
      if (isCaptchaChallengeResult(detailProbe)) {
        return {
          storeId: input.storeId,
          externalStoreId: input.externalStoreId,
          status: "blocked_captcha",
          needsHuman: true,
          origin,
          inspectedAt: nowFn().toISOString(),
          discountCampaigns,
          platformCampaigns: [],
          errorCode: "blocked_captcha",
          errorDetail: `needs_human: 读取活动 ${activityId} 详情时遇到安全验证，已中止。`,
        };
      }
      detail = await driver.exec(buildDiscountDetailScrapeScript(), 60_000);
    }
    const normalized = normalizeScrapedCampaign(rawCampaign, detail, origin);
    if (normalized) {
      discountCampaigns.push(normalized);
    }
  }

  // Read platform campaigns (available + hosted).
  const platformById = new Map<string, ScrapedPlatformCampaign>();
  await driver.visit(buildPlatformCampaignListUrl(origin));
  await driver.exec(
    buildDomReadyWaitScript({
      selector: "table, [class*='activity-card'], [class*='campaign-card']",
      timeoutMs: 8_000,
    }),
    12_000,
  );
  const listPlatformRes = await driver.exec(buildPlatformCampaignScrapeScript("available"), 30_000);
  if (isCaptchaChallengeResult(listPlatformRes)) {
    return {
      storeId: input.storeId,
      externalStoreId: input.externalStoreId,
      status: "blocked_captcha",
      needsHuman: true,
      origin,
      inspectedAt: nowFn().toISOString(),
      discountCampaigns,
      platformCampaigns: [],
      errorCode: "blocked_captcha",
      errorDetail: "needs_human: 读取平台活动列表时遇到安全验证，已中止。",
    };
  }
  for (const raw of Array.isArray(listPlatformRes?.items) ? listPlatformRes.items.map(asRecord) : []) {
    const normalized = normalizePlatformCampaign(raw, "available");
    if (normalized) platformById.set(normalized.campaignId, normalized);
  }

  await driver.visit(buildPlatformCampaignHostingUrl(origin));
  await driver.exec(
    buildDomReadyWaitScript({
      selector: "table, [class*='activity-card'], [class*='campaign-card']",
      timeoutMs: 8_000,
    }),
    12_000,
  );
  const hostedPlatformRes = await driver.exec(buildPlatformCampaignScrapeScript("hosted"), 30_000);
  for (const raw of Array.isArray(hostedPlatformRes?.items) ? hostedPlatformRes.items.map(asRecord) : []) {
    const normalized = normalizePlatformCampaign(raw, "hosted");
    if (normalized) platformById.set(normalized.campaignId, normalized);
  }

  return {
    storeId: input.storeId,
    externalStoreId: input.externalStoreId,
    status: "ok",
    needsHuman: false,
    origin,
    inspectedAt: nowFn().toISOString(),
    discountCampaigns,
    platformCampaigns: [...platformById.values()],
  };
}
