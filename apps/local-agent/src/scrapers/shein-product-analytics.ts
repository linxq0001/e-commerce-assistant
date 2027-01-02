import { z } from "zod";
import { buildCaptchaProbeScript } from "../marketing/shein-marketing-common.js";

export const sheinProductAnalyticsUrl = "https://sso.geiwohuo.com/#/sbn/merchandise/details";

export interface SheinProductAnalyticsOptions {
  seller: string;
  refreshOnly?: boolean;
  maxPages?: number;
  dateUs?: string;
  pageSize?: number;
}

export interface SheinProductAnalyticsItem {
  spu: string;
  skc: string;
  productCode: string;
  title: string;
  imageUrl: string;
  onsaleFlag: string;
  saleFlag: string;
  impressions1d: number | null;
  clicks1d: number | null;
  ctr1dPct: number | null;
  addToCart1d: number | null;
  visitors1d: number | null;
  impressions7d: number | null;
  clicks7d: number | null;
  ctr7dPct: number | null;
  addToCart7d: number | null;
  visitors7d: number | null;
}

export interface SheinProductAnalyticsResult {
  needsLogin?: boolean;
  loginReason?: string;
  dateUs: string;
  period7dStart: string;
  period7dEnd: string;
  siteUsed: string;
  totalSkcs: number;
  pageCounts?: { daily: number[]; weekly: number[] };
  items: SheinProductAnalyticsItem[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function cleanString(value: unknown): string {
  return typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : String(value).trim();
}

function finiteOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function intOrNull(value: unknown): number | null {
  const num = finiteOrNull(value);
  return num === null ? null : Math.round(num);
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function normalizeCtrPct(
  rawRatio: unknown,
  clicks: number | null,
  impressions: number | null,
): number | null {
  const direct = finiteOrNull(rawRatio);
  if (direct !== null) {
    // SHEIN API returns decimal ratios (e.g. 0.0396 for 3.96%). Values > 1 are already percentages.
    return round2(direct <= 1 && direct >= 0 ? direct * 100 : direct);
  }
  if (clicks !== null && impressions !== null && impressions > 0) {
    return round2((clicks / impressions) * 100);
  }
  return null;
}

function formatYyyymmddToDateUs(raw: string): string {
  const digits = raw.replaceAll(/\D/g, "");
  if (digits.length === 8) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
    return raw.trim();
  }
  return "";
}

function extractWindowMetrics(row: Record<string, unknown>) {
  const impressions = intOrNull(row.epsUv ?? row.epsUvIdx);
  const clicks = intOrNull(row.goodsUv ?? row.goodsUvIdx);
  const visitors = clicks;
  const ctrPct = normalizeCtrPct(row.epsGdsCtr ?? row.epsGdsCtrIdx, clicks, impressions);
  const addToCart = intOrNull(row.cartPv ?? row.cartPvIdx ?? row.cartUv ?? row.cartUvIdx);
  return { impressions, clicks, ctrPct, addToCart, visitors };
}

/**
 * Generates a self-contained read-only browser script executed on
 * https://sso.geiwohuo.com/#/sbn/merchandise/details.
 * Captures live SPA XHR auth headers (`x-gw-auth`, etc.) and replays
 * POST /sbn/new_goods/get_skc_diagnose_list for yesterday (T-1) and 7-day windows.
 */
export function sheinProductAnalyticsScript(options: SheinProductAnalyticsOptions): string {
  const maxPages = Math.min(40, Math.max(1, Math.floor(options.maxPages ?? 40)));
  const pageSize = Math.min(100, Math.max(10, Math.floor(options.pageSize ?? 100)));
  return `(async () => {
    const requested = ${JSON.stringify(options.dateUs?.replaceAll("-", "") ?? "")};
    if (location.origin !== "https://sso.geiwohuo.com") return { ok: false, code: "needs_login" };
    const MAX_PAGES = ${maxPages};
    const PAGE_SIZE = ${pageSize};
    const TARGET_PATH = "/sbn/new_goods/get_skc_diagnose_list";

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const isLoginPage = () => {
      const href = String(location.href || "");
      if (/#\\/login\\b/i.test(href) || /passport|sso\\/login/i.test(href)) return true;
      const text = String((document.body && document.body.innerText) || "").slice(0, 1000);
      return /账号登录|扫码登录|Sign in/i.test(text) && !/商品明细|商品分析|SKC列表/.test(text);
    };

    if (isLoginPage()) {
      return { ok: false, code: "needs_login", href: location.href, title: document.title };
    }

    const isDedicatedTab = () => {
      if ((${buildCaptchaProbeScript()}).blockedCaptcha) throw new Error("blocked_captcha");
      const text = document.body?.innerText || "";
      return location.href === ${JSON.stringify(sheinProductAnalyticsUrl)}
        && text.split("半托管店铺\\n")[1]?.split("\\n")[0] === ${JSON.stringify(options.seller)}
        && text.includes("商品明细") && text.includes("SKC列表")
        && !document.hasFocus() && !document.querySelector('[role="dialog"]');
    };
    try {
      if (!isDedicatedTab()) return { ok: false, code: "traffic_tab_busy" };
    } catch (error) {
      if (error.message === "blocked_captcha") return { ok: false, code: "blocked_captcha" };
      throw error;
    }
    if (${options.refreshOnly === true}) {
      location.reload();
      return { ok: false, code: "traffic_refreshing" };
    }
    const captured = { headers: null, body: null };
    const origOpen = XMLHttpRequest.prototype.open;
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origSend = XMLHttpRequest.prototype.send;

    const matchTargetUrl = (url) => typeof url === "string" && url.includes(TARGET_PATH);

    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
      this.__ecaMethod = method;
      this.__ecaUrl = url;
      this.__ecaHeaders = {};
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.setRequestHeader = function(name, value) {
      if (this.__ecaHeaders && typeof name === "string") {
        this.__ecaHeaders[name] = String(value);
      }
      return origSetHeader.call(this, name, value);
    };
    XMLHttpRequest.prototype.send = function(body) {
      try {
        if (matchTargetUrl(this.__ecaUrl) && this.__ecaHeaders && this.__ecaHeaders["x-gw-auth"]) {
          captured.headers = { ...this.__ecaHeaders };
          if (typeof body === "string") {
            try {
              captured.body = JSON.parse(body);
            } catch {
              captured.body = null;
            }
          }
        } else if (matchTargetUrl(this.__ecaUrl) && !captured.headers && this.__ecaHeaders) {
          const hasAuth = Object.keys(this.__ecaHeaders).some((k) => k.toLowerCase() === "x-gw-auth");
          if (hasAuth) {
            captured.headers = { ...this.__ecaHeaders };
            if (typeof body === "string") {
              try {
                captured.body = JSON.parse(body);
              } catch {
                captured.body = null;
              }
            }
          }
        }
      } catch {}
      return origSend.call(this, body);
    };

    try {
      const hasGwAuth = (headers) =>
        Boolean(headers) && Object.keys(headers).some((k) => k.toLowerCase() === "x-gw-auth");

      const waitForCapture = async (timeoutMs) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (hasGwAuth(captured.headers)) return true;
          if (isLoginPage()) return false;
          await sleep(250);
        }
        return hasGwAuth(captured.headers);
      };

      const clickDateRadio = (labelText) => {
        if (!isDedicatedTab()) throw new Error("traffic_tab_busy");
        const nodes = Array.from(document.querySelectorAll("label, button, span"));
        for (const el of nodes) {
          const txt = String(el.textContent || "").trim();
          if (txt === labelText) {
            const rect = el.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              el.click();
              return true;
            }
          }
        }
        return false;
      };

      if (!(await waitForCapture(4000))) {
        if (isLoginPage()) {
          return { ok: false, code: "needs_login", href: location.href, title: document.title };
        }
        clickDateRadio("近7天");
        if (!(await waitForCapture(4500))) {
          clickDateRadio("昨天");
          await waitForCapture(4500);
        }
      }

      if (isLoginPage()) {
        return { ok: false, code: "needs_login", href: location.href, title: document.title };
      }

      if (!hasGwAuth(captured.headers)) {
        return {
          ok: false,
          code: "headers_not_captured",
          href: location.href,
          title: document.title,
        };
      }

      const replayHeaders = {};
      for (const [k, v] of Object.entries(captured.headers)) {
        const lower = k.toLowerCase();
        if (lower === "content-length" || lower === "host") continue;
        replayHeaders[k] = v;
      }
      if (!Object.keys(replayHeaders).some((k) => k.toLowerCase() === "content-type")) {
        replayHeaders["Content-Type"] = "application/json;charset=UTF-8";
      }

      const shiftYyyymmdd = (raw, deltaDays) => {
        const d = String(raw || "").replace(/\\D/g, "");
        if (d.length !== 8) return raw;
        const dtObj = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)) + deltaDays));
        const y = dtObj.getUTCFullYear();
        const m = String(dtObj.getUTCMonth() + 1).padStart(2, "0");
        const day = String(dtObj.getUTCDate()).padStart(2, "0");
        return "" + y + m + day;
      };

      const baseBody = captured.body && typeof captured.body === "object" ? captured.body : {};
      const dtRaw = String(baseBody.dt || baseBody.endDate || "").replace(/\\D/g, "");
      if (dtRaw.length !== 8 || (requested && dtRaw < requested)) {
        return { ok: false, code: "traffic_date_not_ready" };
      }
      const dt = requested || dtRaw;
      const start7d = shiftYyyymmdd(dt, -6);
      const areaCd = "us";

      const postPage = async (startDate, endDate, countrySite, pageNum) => {
        const payload = {
          areaCd,
          dt,
          countrySite,
          startDate,
          endDate,
          pageNum,
          pageSize: PAGE_SIZE,
        };
        const resp = await fetch(TARGET_PATH, {
          method: "POST",
          credentials: "include",
          headers: replayHeaders,
          body: JSON.stringify(payload),
        });
        if (resp.status === 401 || resp.status === 403 || isLoginPage()) throw new Error("needs_login");
        if (!resp.ok) {
          throw new Error("HTTP " + resp.status);
        }
        return await resp.json();
      };

      const fetchWindow = async (startDate, endDate) => {
        const rows = [];
        const pageCounts = [];
        const seen = new Set();
        let expected;
        for (let page = 1; page <= MAX_PAGES; page++) {
          if (!isDedicatedTab()) throw new Error("traffic_tab_busy");
          const result = await postPage(startDate, endDate, ["shein-us"], page);
          if (String(result?.code) !== "0") {
            if (/登录|login|unauth/i.test(String(result?.msg))) throw new Error("needs_login");
            throw new Error("traffic_page_failed");
          }
          const count = Number(result.info?.meta?.count);
          const batch = result.info?.data;
          if (!Number.isSafeInteger(count) || count <= 0 || (expected !== undefined && expected !== count)
            || !Array.isArray(batch) || !batch.length) throw new Error("traffic_incomplete");
          expected = count;
          pageCounts.push(batch.length);
          for (const row of batch) {
            const key = String(row.skc || "").trim();
            if (!key || seen.has(key)) throw new Error("traffic_invalid_skc");
            seen.add(key);
            rows.push(row);
          }
          if (rows.length === expected) return { siteUsed: "shein-us", rows, pageCounts };
          if (rows.length > expected) break;
        }
        throw new Error("traffic_incomplete");
      };

      const win1d = await fetchWindow(dt, dt);
      const win7d = await fetchWindow(start7d, dt);

      const pickNum = (a, b) => (a !== null && a !== undefined ? a : b !== null && b !== undefined ? b : null);
      const toNum = (v) => {
        if (typeof v === "number" && Number.isFinite(v)) return v;
        if (typeof v === "string" && v.trim() !== "") {
          const n = Number(v);
          return Number.isFinite(n) ? n : null;
        }
        return null;
      };
      const toCtrPct = (ratioRaw, clicks, impressions) => {
        const direct = toNum(ratioRaw);
        if (direct !== null) {
          const ratio = impressions > 0 && clicks !== null ? clicks / impressions : null;
          const pct = direct <= 1 || (ratio !== null && Math.abs(direct - ratio) < 0.0001)
            ? direct * 100 : direct;
          return Math.round((pct + Number.EPSILON) * 100) / 100;
        }
        if (clicks !== null && impressions !== null && impressions > 0) {
          return Math.round(((clicks / impressions) * 100 + Number.EPSILON) * 100) / 100;
        }
        return null;
      };

      const bySkc = new Map();
      const ensureItem = (row) => {
        const skc = String(row.skc || "").trim();
        if (!skc) return null;
        let item = bySkc.get(skc);
        if (!item) {
          item = {
            spu: String(row.spu || "").trim(),
            skc,
            productCode: String(row.skuSupplierNo || row.supplierCode || "").trim(),
            title: String(row.goodsName || "").trim(),
            imageUrl: String(row.imgUrl || "").trim(),
            onsaleFlag: String(row.onsaleFlag || "").trim(),
            saleFlag: String(row.saleFlag || "").trim(),
            impressions1d: null,
            clicks1d: null,
            ctr1dPct: null,
            addToCart1d: null,
            visitors1d: null,
            impressions7d: null,
            clicks7d: null,
            ctr7dPct: null,
            addToCart7d: null,
            visitors7d: null,
          };
          bySkc.set(skc, item);
        } else {
          if (!item.spu && row.spu) item.spu = String(row.spu).trim();
          if (!item.productCode && (row.skuSupplierNo || row.supplierCode)) {
            item.productCode = String(row.skuSupplierNo || row.supplierCode).trim();
          }
          if (!item.title && row.goodsName) item.title = String(row.goodsName).trim();
          if (!item.imageUrl && row.imgUrl) item.imageUrl = String(row.imgUrl).trim();
        }
        return item;
      };

      for (const row of win1d.rows) {
        const item = ensureItem(row);
        if (!item) continue;
        const imp = toNum(pickNum(row.epsUv, row.epsUvIdx));
        const clk = toNum(pickNum(row.goodsUv, row.goodsUvIdx));
        const cart = toNum(pickNum(pickNum(row.cartPv, row.cartPvIdx), pickNum(row.cartUv, row.cartUvIdx)));
        item.impressions1d = imp !== null ? Math.round(imp) : null;
        item.clicks1d = clk !== null ? Math.round(clk) : null;
        item.visitors1d = item.clicks1d;
        item.ctr1dPct = toCtrPct(pickNum(row.epsGdsCtr, row.epsGdsCtrIdx), item.clicks1d, item.impressions1d);
        item.addToCart1d = cart !== null ? Math.round(cart) : null;
      }

      for (const row of win7d.rows) {
        const item = ensureItem(row);
        if (!item) continue;
        const imp = toNum(pickNum(row.epsUv, row.epsUvIdx));
        const clk = toNum(pickNum(row.goodsUv, row.goodsUvIdx));
        const cart = toNum(pickNum(pickNum(row.cartPv, row.cartPvIdx), pickNum(row.cartUv, row.cartUvIdx)));
        item.impressions7d = imp !== null ? Math.round(imp) : null;
        item.clicks7d = clk !== null ? Math.round(clk) : null;
        item.visitors7d = item.clicks7d;
        item.ctr7dPct = toCtrPct(pickNum(row.epsGdsCtr, row.epsGdsCtrIdx), item.clicks7d, item.impressions7d);
        item.addToCart7d = cart !== null ? Math.round(cart) : null;
      }

      if (!isDedicatedTab()) return { ok: false, code: "traffic_tab_busy" };
      const items = Array.from(bySkc.values());
      if (items.length !== win1d.rows.length || items.length !== win7d.rows.length) {
        throw new Error("traffic_incomplete");
      }
      const dateUs = dt.slice(0, 4) + "-" + dt.slice(4, 6) + "-" + dt.slice(6, 8);
      const period7dStart = start7d.slice(0, 4) + "-" + start7d.slice(4, 6) + "-" + start7d.slice(6, 8);
      return {
        ok: true,
        siteUsed: win1d.siteUsed || win7d.siteUsed,
        dateUs,
        period7dStart,
        period7dEnd: dateUs,
        totalSkcs: items.length,
        pageCounts: { daily: win1d.pageCounts, weekly: win7d.pageCounts },
        items,
      };
    } catch (error) {
      if (error.message === "blocked_captcha") return { ok: false, code: "blocked_captcha" };
      if (error.message === "traffic_tab_busy") return { ok: false, code: "traffic_tab_busy" };
      if (error.message === "needs_login") return { ok: false, code: "needs_login" };
      throw error;
    } finally {
      XMLHttpRequest.prototype.open = origOpen;
      XMLHttpRequest.prototype.setRequestHeader = origSetHeader;
      XMLHttpRequest.prototype.send = origSend;
    }
  })()`;
}

/**
 * Validates and normalizes either pre-shaped scraper results or raw SHEIN API SKC rows.
 */
export function parseSheinProductAnalyticsPayload(raw: unknown): SheinProductAnalyticsResult {
  const root = asRecord(raw);
  if (root.ok === false) {
    const code = cleanString(root.code);
    if (code === "needs_login") {
      return {
        needsLogin: true,
        loginReason: cleanString(root.href) || "SHEIN 卖家后台需要登录验证",
        dateUs: "",
        period7dStart: "",
        period7dEnd: "",
        siteUsed: "",
        totalSkcs: 0,
        items: [],
      };
    }
    throw new Error(
      `SHEIN product analytics extraction failed: ${code || cleanString(root.error) || "unknown_error"}`,
    );
  }

  const rawItems = Array.isArray(root.items) ? root.items : [];
  const bySkc = new Map<string, SheinProductAnalyticsItem>();

  for (const entry of rawItems) {
    const row = asRecord(entry);
    const skc = cleanString(row.skc);
    if (!skc) continue;

    // Supports both normalized items (from sheinProductAnalyticsScript) and raw SHEIN API rows.
    const hasNormalized1d = "impressions1d" in row || "clicks1d" in row || "ctr1dPct" in row;
    const hasNormalized7d = "impressions7d" in row || "clicks7d" in row || "ctr7dPct" in row;

    const m1 = hasNormalized1d
      ? {
          impressions: intOrNull(row.impressions1d),
          clicks: intOrNull(row.clicks1d),
          visitors: intOrNull(row.visitors1d ?? row.clicks1d),
          ctrPct: finiteOrNull(row.ctr1dPct),
          addToCart: intOrNull(row.addToCart1d),
        }
      : extractWindowMetrics(row);

    const m7 = hasNormalized7d
      ? {
          impressions: intOrNull(row.impressions7d),
          clicks: intOrNull(row.clicks7d),
          visitors: intOrNull(row.visitors7d ?? row.clicks7d),
          ctrPct: finiteOrNull(row.ctr7dPct),
          addToCart: intOrNull(row.addToCart7d),
        }
      : {
          impressions: null,
          clicks: null,
          visitors: null,
          ctrPct: null,
          addToCart: null,
        };

    const existing = bySkc.get(skc);
    if (existing) {
      bySkc.set(skc, {
        ...existing,
        spu: existing.spu || cleanString(row.spu),
        productCode: existing.productCode || cleanString(row.productCode ?? row.skuSupplierNo),
        title: existing.title || cleanString(row.title ?? row.goodsName),
        imageUrl: existing.imageUrl || cleanString(row.imageUrl ?? row.imgUrl),
        onsaleFlag: existing.onsaleFlag || cleanString(row.onsaleFlag),
        saleFlag: existing.saleFlag || cleanString(row.saleFlag),
        impressions1d: m1.impressions ?? existing.impressions1d,
        clicks1d: m1.clicks ?? existing.clicks1d,
        ctr1dPct: m1.ctrPct ?? existing.ctr1dPct,
        addToCart1d: m1.addToCart ?? existing.addToCart1d,
        visitors1d: m1.visitors ?? existing.visitors1d,
        impressions7d: m7.impressions ?? existing.impressions7d,
        clicks7d: m7.clicks ?? existing.clicks7d,
        ctr7dPct: m7.ctrPct ?? existing.ctr7dPct,
        addToCart7d: m7.addToCart ?? existing.addToCart7d,
        visitors7d: m7.visitors ?? existing.visitors7d,
      });
    } else {
      bySkc.set(skc, {
        spu: cleanString(row.spu),
        skc,
        productCode: cleanString(row.productCode ?? row.skuSupplierNo),
        title: cleanString(row.title ?? row.goodsName),
        imageUrl: cleanString(row.imageUrl ?? row.imgUrl),
        onsaleFlag: cleanString(row.onsaleFlag),
        saleFlag: cleanString(row.saleFlag),
        impressions1d: m1.impressions,
        clicks1d: m1.clicks,
        ctr1dPct: m1.ctrPct,
        addToCart1d: m1.addToCart,
        visitors1d: m1.visitors,
        impressions7d: m7.impressions,
        clicks7d: m7.clicks,
        ctr7dPct: m7.ctrPct,
        addToCart7d: m7.addToCart,
        visitors7d: m7.visitors,
      });
    }
  }

  const counts = z.array(z.number().int().positive()).min(1);
  const pageCounts = z.object({ daily: counts, weekly: counts }).optional().parse(root.pageCounts);
  if (pageCounts && (rawItems.length !== bySkc.size || root.totalSkcs !== bySkc.size
    || Object.values(pageCounts).some((pages) => pages.reduce((sum, n) => sum + n, 0) !== bySkc.size))) {
    throw new Error("traffic_incomplete");
  }
  const dateUs = formatYyyymmddToDateUs(cleanString(root.dateUs));
  const period7dEnd = formatYyyymmddToDateUs(cleanString(root.period7dEnd)) || dateUs;
  const period7dStart = formatYyyymmddToDateUs(cleanString(root.period7dStart)) || dateUs;
  const items = [...bySkc.values()];
  return {
    dateUs,
    period7dStart,
    period7dEnd,
    siteUsed: cleanString(root.siteUsed),
    totalSkcs: items.length,
    ...(pageCounts ? { pageCounts } : {}),
    items,
  };
}
