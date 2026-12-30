import { MarketAnalysisError } from "./errors.js";

export interface SheinMarketKeywordEntry {
  rank: number;
  keyword: string;
  translation: string;
  category: string;
  searchPopularity: string;
  searchGrowthRate: string;
  rankingType: "popular" | "fast_growing";
}

export interface SheinMarketKeywordsOptions {
  category?: string;
  site?: "US";
  limit?: number;
}

export interface SheinMarketKeywordsResult {
  site: "US";
  categoryLabel: string;
  statisticsPeriod: string;
  collectedAt: string;
  popular: SheinMarketKeywordEntry[];
  fastGrowing: SheinMarketKeywordEntry[];
}

export interface SheinTrendingProductEntry {
  rank: number;
  productId: string;
  productUrl: string;
  title: string;
  mainImageUrl: string;
  priceUsd: number | null;
  reviewCount: number;
  keywords: string[];
  category: string;
  salesTrend: string;
}

export interface SheinTrendingProductsResult {
  site: "US";
  categoryLabel: string;
  statisticsPeriod: string;
  collectedAt: string;
  items: SheinTrendingProductEntry[];
}

export const sheinMarketAnalysisUrl =
  "https://sso.geiwohuo.com/#/sbn/market-analysis?activity=MarketingSearchRank";

export const sheinTrendingProductsUrl =
  "https://sso.geiwohuo.com/#/sbn/market-analysis?activity=MarketingGoodsRank";

export function parseMarketAnalysisKeywordRows(
  raw: unknown,
  rankingType: "popular" | "fast_growing",
  limit = 200,
): SheinMarketKeywordEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new MarketAnalysisError(
      "market_analysis_empty",
      `SHEIN market analysis returned no rows for ${rankingType} searches.`,
      409,
    );
  }
  const boundedLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
  const entries: SheinMarketKeywordEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const rankValue = Number(
      record.rank ?? record.index ?? record.sort ?? record.topRank ?? record.ranking,
    );
    const keyword = cleanText(
      record.keyword ?? record.originalSearchTerm ?? record.searchWord ?? record.word ?? record.term,
    );
    if (!Number.isInteger(rankValue) || rankValue < 1 || !keyword) continue;
    const cateInfo = record.cateInfo && typeof record.cateInfo === "object"
      ? record.cateInfo as Record<string, unknown>
      : null;
    const catePath = cateInfo
      ? [cateInfo.skuCate1Nm, cateInfo.skuCate2Nm, cateInfo.skuCate3Nm, cateInfo.skuCate4Nm]
        .map((part) => cleanText(part))
        .filter(Boolean)
        .join("/")
      : "";
    entries.push({
      rank: rankValue,
      keyword,
      translation: cleanText(
        record.translation ?? record.translateSearchWord ?? record.keywordCn ?? record.wordCn ?? record.zhWord,
      ),
      category: cleanText(record.category ?? record.categoryName ?? record.cateName) || catePath,
      searchPopularity: cleanMetric(
        record.searchPopularity ?? record.popularity ?? record.hotIndex ?? record.searchIndex,
      ),
      searchGrowthRate: cleanMetric(
        record.searchGrowthRate ?? record.growthRate ?? record.riseRate ?? record.soarRate,
      ),
      rankingType,
    });
  }
  entries.sort((a, b) => a.rank - b.rank);
  const capped = entries.slice(0, boundedLimit);
  if (capped.length === 0) {
    throw new MarketAnalysisError(
      "market_analysis_unrecognized",
      `SHEIN market analysis rows for ${rankingType} searches could not be parsed.`,
      409,
    );
  }
  for (let index = 0; index < capped.length; index += 1) {
    if (capped[index]!.rank !== index + 1) {
      throw new MarketAnalysisError(
        "market_analysis_rank_gap",
        `SHEIN market analysis ${rankingType} ranks must be sequential starting at 1 (found ${capped[index]!.rank} at position ${index + 1}).`,
        409,
      );
    }
  }
  return capped;
}

export function parseSheinMarketKeywordsPayload(
  payload: unknown,
  options: { limit?: number; now?: () => Date } = {},
): SheinMarketKeywordsResult {
  if (!payload || typeof payload !== "object") {
    throw new MarketAnalysisError(
      "market_analysis_unrecognized",
      "The SHEIN market analysis page returned an empty response.",
      409,
    );
  }
  const record = payload as Record<string, unknown>;
  if (record.ok !== true) {
    const code = record.code === "needs_login" ? "store_connection_required" : "market_analysis_unrecognized";
    throw new MarketAnalysisError(
      code,
      cleanText(record.reason) || "Could not read SHEIN market analysis keywords.",
      409,
    );
  }
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 200)));
  const popular = parseMarketAnalysisKeywordRows(record.popularRows, "popular", limit);
  const fastGrowing = parseMarketAnalysisKeywordRows(record.fastGrowingRows, "fast_growing", limit);
  return {
    site: "US",
    categoryLabel: cleanText(record.categoryLabel) || "Women Shoes",
    statisticsPeriod: cleanText(record.statisticsPeriod) || "Recent",
    collectedAt: cleanText(record.collectedAt) || (options.now ?? (() => new Date()))().toISOString(),
    popular,
    fastGrowing,
  };
}

const marketCategoryTargets: Record<string, string[]> = {
  women_shoes: ["Women Shoes", "女士鞋子"],
  women_apparel: ["Women Apparel", "Women Clothing", "女装", "女士服装"],
  women_bags: ["女士包包", "Women Bags", "Women's Bags", "Women Handbags", "女包", "女士包袋", "女士箱包"],
  women_brooches: ["女士胸针", "Women Brooches", "Women's Brooches", "Brooches", "Brooches & Pins"],
};

const marketCategoryPaths: Record<string, string[][]> = {
  women_shoes: [
    ["鞋子", "Shoes"],
    ["女士鞋子", "Women Shoes"],
  ],
  women_bags: [
    ["箱包", "Bags & Luggage", "Bags"],
    ["女士包包", "Women Bags", "Women's Bags", "Women Handbags", "女包", "女士包袋", "女士箱包"],
  ],
  women_brooches: [
    ["服饰装饰品", "Apparel Accessories", "Accessories", "Jewelry & Accessories"],
    ["女士配饰", "Women Accessories", "Women's Accessories"],
    ["女士胸针", "Women Brooches", "Women's Brooches", "Brooches", "Brooches & Pins"],
  ],
};

export function sheinMarketAnalysisScript(options: SheinMarketKeywordsOptions): string {
  const category = options.category ?? "women_shoes";
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 200)));
  const categoryTargets = marketCategoryTargets[category] ?? marketCategoryTargets.women_shoes;
  const categoryPath = marketCategoryPaths[category] ?? [];

  return `(async () => {
    const limit = ${JSON.stringify(limit)};
    const categoryTargets = ${JSON.stringify(categoryTargets)};
    const categoryPath = ${JSON.stringify(categoryPath)};
    const clean = (v) => String(v == null ? '' : v).replace(/\\s+/g, ' ').trim();
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };

    const href = location.href || '';
    if (href.includes('#/login') || /账号登录|扫码登录|安全验证/.test(document.body?.innerText || '')) {
      return JSON.stringify({ ok: false, code: 'needs_login', reason: 'The SHEIN store session needs login.' });
    }

    // 拦截或读取市场分析页内部 JSON 响应，同时保留 DOM 表格抽取兜底。
    const captured = { popular: null, fastGrowing: null };
    const origFetch = window.fetch;
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    const inspectPayload = (urlText, data) => {
      try {
        const list =
          data?.info?.list || data?.info?.data || data?.info?.records ||
          data?.data?.list || data?.data?.records || data?.list || data?.records;
        if (!Array.isArray(list) || list.length === 0) return;
        const first = list[0] || {};
        if (!(first.searchWord || first.keyword || first.word || first.originalSearchTerm)) return;
        const lowerUrl = String(urlText || '').toLowerCase();
        if (lowerUrl.includes('soar') || lowerUrl.includes('fast') || lowerUrl.includes('rise') || first.riseRate || first.searchGrowthRate) {
          captured.fastGrowing = captured.fastGrowing ? captured.fastGrowing.concat(list) : list.slice();
        } else {
          captured.popular = captured.popular ? captured.popular.concat(list) : list.slice();
        }
      } catch {}
    };

    window.fetch = async (...args) => {
      const res = await origFetch.apply(window, args);
      try {
        const cloned = res.clone();
        cloned.json().then((json) => inspectPayload(args[0]?.url || args[0], json)).catch(() => {});
      } catch {}
      return res;
    };
    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
      this.__maUrl = url;
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function(...args) {
      this.addEventListener('load', () => {
        try {
          if (typeof this.responseText === 'string' && this.responseText.trim().startsWith('{')) {
            inspectPayload(this.__maUrl, JSON.parse(this.responseText));
          }
        } catch {}
      });
      return origSend.apply(this, args);
    };

    const waitUntil = async (fn, timeoutMs = 15000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const val = fn();
        if (val) return val;
        await sleep(250);
      }
      return null;
    };

    const findTab = (patterns) => {
      const candidates = Array.from(document.querySelectorAll('[role="tab"], .soui-tabs-tab, .el-tabs__item, button, a, div'))
        .filter((el) => {
          if (!isVisible(el)) return false;
          const text = clean(el.textContent);
          return text.length > 0 && text.length < 40;
        });
      for (const re of patterns) {
        const match = candidates.find((el) => re.test(clean(el.textContent)));
        if (match) return match;
      }
      return null;
    };

    const ensureSearchRankingFilters = async () => {
      // 1. 确保位于「缺货热搜词」Tab
      const outerTab = findTab([/^缺货热搜词$/, /缺货热搜词/]);
      if (outerTab) {
        const cls = String(outerTab.className || '');
        const selected =
          outerTab.getAttribute?.('aria-selected') === 'true' || /active|selected/i.test(cls);
        if (!selected) {
          outerTab.click?.();
          await sleep(1000);
        }
      }

      // 2. 确认站点为 shein-us
      const selectControls = Array.from(
        document.querySelectorAll('.soui-select, .el-select, [role="combobox"], select'),
      ).filter(isVisible);
      const siteSelect = selectControls.find((el) => {
        const text = clean(el.textContent);
        const rowText = clean(el.parentElement?.textContent || '');
        return (/shein-/i.test(text) || /^站点/.test(rowText)) && !/条|页|page/i.test(text);
      });
      if (siteSelect && !/shein-us/i.test(clean(siteSelect.textContent))) {
        siteSelect.click?.();
        await sleep(300);
        const usOpt = Array.from(
          document.querySelectorAll('.soui-select-option, [role="option"], .el-select-dropdown__item, li, option'),
        ).find((el) => isVisible(el) && /shein-us/i.test(clean(el.textContent)));
        if (usOpt) {
          usOpt.click?.();
          await sleep(1000);
        } else {
          document.body?.click?.();
          await sleep(200);
        }
      }

      // 3. 确认类目为目标类目（女鞋为「女士鞋子」，不能停留在「鞋子」）
      const getCategoryControl = () =>
        Array.from(document.querySelectorAll('.soui-cascader, .el-cascader')).find((el) => {
          if (!isVisible(el)) return false;
          const text = clean(el.textContent);
          const rowText = clean(el.parentElement?.textContent || '');
          return (/类目/.test(rowText) || /cascader/i.test(String(el.className || ''))) && !/条|页|page/i.test(text);
        });
      const getSelectedTags = (ctrl) =>
        ctrl
          ? Array.from(ctrl.querySelectorAll('.soui-cascader-tag'))
            .map((t) => clean(t.textContent))
            .filter((t) => t && t !== '+')
          : [];
      const hasTargetCategory = (ctrl) => {
        const tags = getSelectedTags(ctrl);
        if (tags.length > 0) {
          return tags.some((tag) => categoryTargets.some((label) => tag === label || tag.includes(label)));
        }
        const text = clean(ctrl?.textContent || '');
        return categoryTargets.some((label) => text.includes(label));
      };
      const categoryControl = getCategoryControl();
      if (categoryControl && !hasTargetCategory(categoryControl)) {
        const prevRows = readVisibleTableRows(1, 10);
        const prevSig = prevRows[0] ? clean(prevRows[0].searchWord || prevRows[0].keyword || '') : '';
        const openCascader = async () => {
          const targets = [
            categoryControl.querySelector('input'),
            categoryControl.querySelector('.soui-cascader-result'),
            categoryControl.querySelector('.soui-cascader-result-wrapper'),
            categoryControl,
          ].filter(Boolean);
          for (const t of targets) {
            t.dispatchEvent?.(new PointerEvent('pointerdown', { bubbles: true }));
            t.dispatchEvent?.(new MouseEvent('mousedown', { bubbles: true }));
            t.focus?.();
            t.dispatchEvent?.(new PointerEvent('pointerup', { bubbles: true }));
            t.dispatchEvent?.(new MouseEvent('mouseup', { bubbles: true }));
            t.click?.();
            await sleep(250);
            if (document.querySelector('.soui-cascader-picker-wrapper-show')) return true;
          }
          return false;
        };
        await openCascader();
        const getMenuItems = () => {
          const picker = document.querySelector('.soui-cascader-picker-wrapper-show');
          if (picker) {
            return Array.from(picker.querySelectorAll('.soui-cascader-option-inner, .soui-cascader-option')).filter(isVisible);
          }
          return Array.from(document.querySelectorAll('.soui-cascader-option-inner, .soui-cascader-menu-item, .soui-cascader-node, .el-cascader-node, .soui-select-option, [role="menuitem"], [role="option"], li')).filter(isVisible);
        };
        const findTargetNode = () =>
          getMenuItems().find((el) => categoryTargets.some((label) => clean(el.textContent) === label));
        let targetNode = findTargetNode();
        if (!targetNode && Array.isArray(categoryPath) && categoryPath.length > 1) {
          for (const levelAliases of categoryPath.slice(0, -1)) {
            const parentNode = getMenuItems().find((el) => levelAliases.some((label) => clean(el.textContent).toLowerCase() === label.toLowerCase()));
            if (parentNode) {
              parentNode.dispatchEvent?.(new MouseEvent('mouseenter', { bubbles: true }));
              parentNode.dispatchEvent?.(new MouseEvent('mouseover', { bubbles: true }));
              parentNode.click?.();
              await sleep(400);
            }
          }
          targetNode = findTargetNode();
        }
        if (targetNode) {
          targetNode.click?.();
          const checkbox = targetNode.querySelector?.('input[type="checkbox"]');
          if (checkbox && !checkbox.checked) {
            checkbox.click?.();
          }
          await sleep(600);
        }
        const confirmBtn = Array.from(document.querySelectorAll('button')).find(
          (el) => isVisible(el) && /^(?:确定|确认|OK|Confirm)$/i.test(clean(el.textContent)),
        );
        if (confirmBtn) {
          confirmBtn.click?.();
          await sleep(600);
        } else {
          document.body?.click?.();
          await sleep(400);
        }
        const switched = await waitUntil(() => hasTargetCategory(getCategoryControl()), 5000);
        if (!switched) {
          const currentCtrl = getCategoryControl();
          const currentTags = getSelectedTags(currentCtrl);
          return {
            ok: false,
            code: 'category_switch_failed',
            reason: 'Failed to switch SHEIN market analysis category to ' + categoryTargets[0] + ' (current: ' + (currentTags.join('/') || clean(currentCtrl?.textContent || '') || 'unknown') + ').',
          };
        }
        await sleep(800);
        await waitUntil(() => {
          const rows = readVisibleTableRows(1, 10);
          if (rows.length === 0) return false;
          if (!prevSig) return true;
          return clean(rows[0].searchWord || rows[0].keyword || '') !== prevSig;
        }, 10000);
      }
      return { ok: true };
    };

    const readFiberRowData = (tr) => {
      try {
        const fiberKey = Object.keys(tr).find(
          (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
        );
        let node = fiberKey ? tr[fiberKey] : null;
        for (let i = 0; i < 15 && node; i += 1) {
          const props = node.memoizedProps;
          if (props?.rawData && typeof props.rawData === 'object' && !Array.isArray(props.rawData)) return props.rawData;
          if (Array.isArray(props?.row) && props.row[0]?.data) return props.row[0].data;
          if (Array.isArray(props?.record) && props.record[0]?.data) return props.record[0].data;
          if (props?.record && typeof props.record === 'object' && !Array.isArray(props.record)) {
            return props.record.data || props.record;
          }
          if (props?.row && typeof props.row === 'object' && !Array.isArray(props.row)) return props.row;
          if (props?.data && typeof props.data === 'object' && !Array.isArray(props.data)) return props.data;
          node = node.return;
        }
      } catch {}
      return null;
    };

    const readVisibleTableRows = (pageIndex = 1, pageSizeEstimate = 10) => {
      const tables = Array.from(document.querySelectorAll('table')).filter(isVisible);
      for (const table of tables) {
        const headerCells = Array.from(table.querySelectorAll('thead th, tr:first-child th')).map((th) => clean(th.textContent));
        const bodyRows = Array.from(table.querySelectorAll('tbody tr')).filter((tr) => isVisible(tr));
        if (bodyRows.length === 0) continue;
        const parsed = [];
        for (let rowIdx = 0; rowIdx < bodyRows.length; rowIdx += 1) {
          const tr = bodyRows[rowIdx];
          const fiberData = readFiberRowData(tr);
          if (fiberData && (fiberData.searchWord || fiberData.keyword || fiberData.word || fiberData.originalSearchTerm)) {
            const rankNum = Number(fiberData.rank ?? fiberData.index) || ((pageIndex - 1) * pageSizeEstimate + rowIdx + 1);
            parsed.push({
              rank: rankNum,
              searchWord: fiberData.searchWord ?? fiberData.keyword ?? fiberData.word ?? fiberData.originalSearchTerm,
              translateSearchWord: fiberData.translateSearchWord ?? fiberData.translation ?? fiberData.wordCn ?? fiberData.keywordCn,
              cateInfo: fiberData.cateInfo,
              category: fiberData.categoryName ?? fiberData.cateName ?? fiberData.category,
              searchPopularity: fiberData.searchPopularity ?? fiberData.searchIndex ?? fiberData.hotIndex ?? fiberData.popularity,
              searchGrowthRate: fiberData.searchGrowthRate ?? fiberData.growthRate ?? fiberData.riseRate ?? fiberData.soarRate,
            });
            continue;
          }
          const cells = Array.from(tr.querySelectorAll('td')).map((td) => clean(td.textContent));
          if (cells.length < 2) continue;
          // 1-3 名常以奖牌图标显示，td[0] 只含「上升6名」等涨跌文案，不能把涨跌名次当成 rank。
          const pureRankMatch = /^(\\d+)$/.exec(cells[0] || '');
          const rankNum = pureRankMatch
            ? Number(pureRankMatch[1])
            : ((pageIndex - 1) * pageSizeEstimate + rowIdx + 1);
          const findByHeader = (re, fallbackIdx) => {
            const idx = headerCells.findIndex((h) => re.test(h));
            return idx >= 0 && cells[idx] !== undefined ? cells[idx] : (cells[fallbackIdx] || '');
          };
          parsed.push({
            rank: rankNum,
            keyword: findByHeader(/search term|搜索词|关键词|keyword/i, 1),
            translation: findByHeader(/translation|翻译|中文/i, 2),
            category: findByHeader(/category|类目|分类/i, 3),
            searchPopularity: findByHeader(/popularity|热度|指数/i, 4),
            searchGrowthRate: findByHeader(/growth|飙升|增速|涨幅/i, 5),
          });
        }
        if (parsed.length > 0) return parsed;
      }
      return [];
    };

    const collectActiveRanking = async (expectedKind) => {
      const targetTab = expectedKind === 'popular'
        ? findTab([/^搜索人气榜$/, /搜索人气榜/, /popular search/i, /热门搜索/, /^缺货热搜词榜$/])
        : findTab([/^搜索增速榜$/, /搜索增速榜/, /fast[- ]growing/i, /飙升/, /soaring/i]);
      if (targetTab) {
        targetTab.click();
        await sleep(1200);
      }

      await waitUntil(() => readVisibleTableRows(1, 10).length > 0, 10000);
      const collected = new Map();

      // 尝试切换到最大可用分页条数（优先 100，其次 50 等，精准定位分页尺寸下拉避免误触站点下拉框）
      const pageSizeSelect = Array.from(document.querySelectorAll('.soui-pagination-size-list .soui-select, .el-pagination__sizes, .soui-select, select'))
        .find((el) => isVisible(el) && /\\d+\\s*(?:条|items?)?\\s*\\/\\s*(?:页|page)/i.test(clean(el.textContent)));
      if (pageSizeSelect) {
        const curMatch = clean(pageSizeSelect.textContent).match(/(\\d+)\\s*(?:条|items?)?\\s*\\/\\s*(?:页|page)/i);
        const currentPageSize = curMatch ? Number(curMatch[1]) : 10;
        if (currentPageSize < 100) {
          pageSizeSelect.click();
          await sleep(300);
          const sizeOptions = Array.from(document.querySelectorAll('.soui-select-option, [role="option"], .el-select-dropdown__item, li, option'))
            .map((el) => {
              if (!isVisible(el)) return null;
              const m = clean(el.textContent).match(/^(\\d+)(?:\\s*(?:条|items?)?\\s*\\/\\s*(?:页|page))?$/i);
              const size = m ? Number(m[1]) : 0;
              return size >= 10 && size <= 200 ? { el, size } : null;
            })
            .filter(Boolean)
            .sort((a, b) => b.size - a.size);
          const bestOpt = sizeOptions[0];
          if (bestOpt && bestOpt.size > currentPageSize) {
            bestOpt.el.click();
            await sleep(1000);
            await waitUntil(() => readVisibleTableRows(1, bestOpt.size).length > 0, 8000);
          } else {
            document.body?.click();
            await sleep(200);
          }
        }
      }

      const findPagerButton = (pageNum) => {
        const target = String(pageNum);
        const selectors = ['.soui-pagination-button-item', '.soui-pagination-item', '.el-pager li', 'button, a'];
        for (const sel of selectors) {
          const match = Array.from(document.querySelectorAll(sel))
            .find((el) => isVisible(el) && clean(el.textContent) === target);
          if (match) return match;
        }
        return null;
      };

      const initialRows = readVisibleTableRows(1, 10);
      if (initialRows.length > 0 && initialRows[0].rank !== 1) {
        const pageOneBtn = findPagerButton(1);
        if (pageOneBtn) {
          pageOneBtn.click();
          await sleep(800);
          await waitUntil(() => {
            const rows = readVisibleTableRows(1, 10);
            return rows.length > 0 && rows[0].rank === 1;
          }, 8000);
        }
      }

      const firstPageRows = readVisibleTableRows(1, 100);
      const pageSize = Math.max(1, firstPageRows.length || 10);
      const pagesNeeded = Math.ceil(limit / pageSize);
      for (const row of firstPageRows) {
        if (row.rank <= limit && !collected.has(row.rank)) {
          collected.set(row.rank, row);
        }
      }

      for (let pageIndex = 2; pageIndex <= pagesNeeded && collected.size < limit; pageIndex += 1) {
        const pagerBtn = findPagerButton(pageIndex);
        if (!pagerBtn) break;
        pagerBtn.click();
        await sleep(1200);
        const expectedFirstRank = (pageIndex - 1) * pageSize + 1;
        await waitUntil(() => {
          const rows = readVisibleTableRows(pageIndex, pageSize);
          return rows.length > 0 && rows[0].rank === expectedFirstRank;
        }, 8000);
        const rows = readVisibleTableRows(pageIndex, pageSize);
        for (const row of rows) {
          if (row.rank <= limit && !collected.has(row.rank)) {
            collected.set(row.rank, row);
          }
        }
      }

      const domRows = Array.from(collected.values()).sort((a, b) => a.rank - b.rank);
      if (domRows.length > 0) return domRows;
      const netRows = expectedKind === 'popular' ? captured.popular : captured.fastGrowing;
      return Array.isArray(netRows) ? netRows.slice(0, limit) : [];
    };

    try {
      await waitUntil(() => document.querySelector('table') || findTab([/搜索人气榜/, /搜索增速榜/, /缺货热搜词/, /popular search/i, /热门搜索/, /飙升/]), 15000);
      const filterResult = await ensureSearchRankingFilters();
      if (filterResult && filterResult.ok === false) {
        return JSON.stringify(filterResult);
      }
      captured.popular = null;
      captured.fastGrowing = null;
      const siteText = clean(document.body?.innerText || '').slice(0, 1500);
      const periodMatch = siteText.match(/(\\d{4}[-/]\\d{2}[-/]\\d{2}\\s*[~-]\\s*\\d{4}[-/]\\d{2}[-/]\\d{2})/);
      const matchedCategory = categoryTargets.find((label) => siteText.includes(label)) || categoryTargets[0];

      const popularRows = await collectActiveRanking('popular');
      const fastGrowingRows = await collectActiveRanking('fast_growing');

      return JSON.stringify({
        ok: true,
        site: 'US',
        categoryLabel: matchedCategory,
        statisticsPeriod: periodMatch ? periodMatch[1] : 'Current Window',
        collectedAt: new Date().toISOString(),
        popularRows,
        fastGrowingRows,
      });
    } finally {
      window.fetch = origFetch;
      XMLHttpRequest.prototype.open = origOpen;
      XMLHttpRequest.prototype.send = origSend;
    }
  })()`;
}

function cleanText(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function cleanMetric(value: unknown): string {
  const text = cleanText(value);
  return text || "0";
}

export function parseMarketAnalysisTrendingProducts(
  raw: unknown,
  limit = 200,
): SheinTrendingProductEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new MarketAnalysisError(
      "market_analysis_empty",
      "SHEIN market analysis returned no rows for trending products.",
      409,
    );
  }
  const boundedLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
  const entries: SheinTrendingProductEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const rankValue = Number(
      record.rank ?? record.index ?? record.sort ?? record.topRank ?? record.ranking,
    );
    const productId = cleanText(
      record.skc ?? record.goodsId ?? record.goods_id ?? record.productId ?? record.spu ?? record.id,
    ) || `rank-${rankValue}`;
    const title = cleanText(
      record.goodsName ?? record.goods_name ?? record.title ?? record.productName ?? record.name,
    );
    const mainImageUrl = normalizeSellerImageUrl(
      record.imgUrl ?? record.goodsImg ?? record.goods_img ?? record.mainImageUrl ?? record.imageUrl ?? record.img,
    );
    const rawUrl = cleanText(record.productUrl ?? record.url ?? record.href);
    const productUrl = rawUrl.startsWith("http") && !/\.(?:jpg|jpeg|png|webp)(?:\?|$)/i.test(rawUrl)
      ? rawUrl
      : /^\d+$/.test(productId)
        ? `https://us.shein.com/product-p-${productId}.html`
        : `https://us.shein.com/pdsearch/${encodeURIComponent(productId)}/`;
    const priceUsd = parsePriceUsd(
      record.priceUsd ?? record.salePriceUsd ?? record.salePrice ?? record.price,
    );
    const reviewCount = parseOptionalInt(
      record.reviewCount ?? record.commentNum ?? record.comment_num ?? record.reviews,
    );
    if (!Number.isInteger(rankValue) || rankValue < 1 || !title || !mainImageUrl) continue;
    const keywords = Array.isArray(record.relatedSearchWordList)
      ? record.relatedSearchWordList
        .map((w) => (w && typeof w === "object" ? cleanText((w as Record<string, unknown>).searchWord) : ""))
        .filter(Boolean)
      : Array.isArray(record.keywords)
        ? record.keywords.map((k) => cleanText(k)).filter(Boolean)
        : cleanText(record.keywords ?? record.searchWords ?? record.hotWords)
          .split(/[,|/;]+/)
          .map((k) => k.trim())
          .filter(Boolean);
    const cateInfo = record.cateInfo && typeof record.cateInfo === "object"
      ? record.cateInfo as Record<string, unknown>
      : null;
    const catePath = cateInfo
      ? [cateInfo.skuCate1Nm, cateInfo.skuCate2Nm, cateInfo.skuCate3Nm, cateInfo.skuCate4Nm]
        .map((part) => cleanText(part))
        .filter(Boolean)
        .join("/")
      : "";
    entries.push({
      rank: rankValue,
      productId,
      productUrl,
      title,
      mainImageUrl,
      priceUsd,
      reviewCount,
      keywords,
      category: cleanText(record.category ?? record.categoryName ?? record.cateName) || catePath,
      salesTrend: cleanText(
        record.salesTrend ?? record.trend ?? record.growthRate ?? record.salesIndex ?? record.rankIncrease,
      ),
    });
  }
  entries.sort((a, b) => a.rank - b.rank);
  const capped = entries.slice(0, boundedLimit);
  if (capped.length === 0) {
    throw new MarketAnalysisError(
      "market_analysis_unrecognized",
      "SHEIN trending products rows could not be parsed.",
      409,
    );
  }
  for (let index = 0; index < capped.length; index += 1) {
    if (capped[index]!.rank !== index + 1) {
      throw new MarketAnalysisError(
        "market_analysis_rank_gap",
        `SHEIN trending products ranks must be sequential starting at 1 (found ${capped[index]!.rank} at position ${index + 1}).`,
        409,
      );
    }
  }
  return capped;
}

export function parseSheinTrendingProductsPayload(
  payload: unknown,
  options: { limit?: number; now?: () => Date } = {},
): SheinTrendingProductsResult {
  if (!payload || typeof payload !== "object") {
    throw new MarketAnalysisError(
      "market_analysis_unrecognized",
      "The SHEIN trending products page returned an empty response.",
      409,
    );
  }
  const record = payload as Record<string, unknown>;
  if (record.ok !== true) {
    const code = record.code === "needs_login" ? "store_connection_required" : "market_analysis_unrecognized";
    throw new MarketAnalysisError(
      code,
      cleanText(record.reason) || "Could not read SHEIN trending products.",
      409,
    );
  }
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 200)));
  const items = parseMarketAnalysisTrendingProducts(record.items, limit);
  return {
    site: "US",
    categoryLabel: cleanText(record.categoryLabel) || "Women Shoes",
    statisticsPeriod: cleanText(record.statisticsPeriod) || "Recent",
    collectedAt: cleanText(record.collectedAt) || (options.now ?? (() => new Date()))().toISOString(),
    items,
  };
}

export function sheinTrendingProductsScript(options: SheinMarketKeywordsOptions): string {
  const category = options.category ?? "women_shoes";
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 200)));
  const categoryTargets = marketCategoryTargets[category] ?? marketCategoryTargets.women_shoes;
  const categoryPath = marketCategoryPaths[category] ?? [];

  return `(async () => {
    const limit = ${JSON.stringify(limit)};
    const categoryTargets = ${JSON.stringify(categoryTargets)};
    const categoryPath = ${JSON.stringify(categoryPath)};
    const clean = (v) => String(v == null ? '' : v).replace(/\\s+/g, ' ').trim();
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };

    const href = location.href || '';
    if (href.includes('#/login') || /账号登录|扫码登录|安全验证/.test(document.body?.innerText || '')) {
      return JSON.stringify({ ok: false, code: 'needs_login', reason: 'The SHEIN store session needs login.' });
    }

    let capturedItems = [];
    const origFetch = window.fetch;
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    const inspectGoodsPayload = (data) => {
      try {
        const list =
          data?.info?.list || data?.info?.data || data?.info?.records ||
          data?.data?.list || data?.data?.records || data?.list || data?.records;
        if (!Array.isArray(list) || list.length === 0) return;
        const first = list[0] || {};
        if (first.goodsId || first.goods_id || first.goodsName || first.goodsImg || first.spu) {
          capturedItems = capturedItems.concat(list);
        }
      } catch {}
    };

    window.fetch = async (...args) => {
      const res = await origFetch.apply(window, args);
      try {
        res.clone().json().then(inspectGoodsPayload).catch(() => {});
      } catch {}
      return res;
    };
    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function(...args) {
      this.addEventListener('load', () => {
        try {
          if (typeof this.responseText === 'string' && this.responseText.trim().startsWith('{')) {
            inspectGoodsPayload(JSON.parse(this.responseText));
          }
        } catch {}
      });
      return origSend.apply(this, args);
    };

    const waitUntil = async (fn, timeoutMs = 15000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const val = fn();
        if (val) return val;
        await sleep(250);
      }
      return null;
    };

    const readFiberRowData = (tr) => {
      try {
        const fiberKey = Object.keys(tr).find(
          (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
        );
        let node = fiberKey ? tr[fiberKey] : null;
        for (let i = 0; i < 15 && node; i += 1) {
          const props = node.memoizedProps;
          if (props?.rawData && typeof props.rawData === 'object' && !Array.isArray(props.rawData)) return props.rawData;
          if (Array.isArray(props?.row) && props.row[0]?.data) return props.row[0].data;
          if (Array.isArray(props?.record) && props.record[0]?.data) return props.record[0].data;
          if (props?.record && typeof props.record === 'object' && !Array.isArray(props.record)) {
            return props.record.data || props.record;
          }
          if (props?.row && typeof props.row === 'object' && !Array.isArray(props.row)) return props.row;
          if (props?.data && typeof props.data === 'object' && !Array.isArray(props.data)) return props.data;
          node = node.return;
        }
      } catch {}
      return null;
    };

    const readVisibleGoodsRows = (pageIndex, pageSizeEstimate) => {
      const tables = Array.from(document.querySelectorAll('table')).filter(isVisible);
      for (const table of tables) {
        const headerCells = Array.from(table.querySelectorAll('thead th, tr:first-child th')).map((th) => clean(th.textContent));
        const bodyRows = Array.from(table.querySelectorAll('tbody tr')).filter(isVisible);
        if (bodyRows.length === 0) continue;
        const parsed = [];
        for (let rowIdx = 0; rowIdx < bodyRows.length; rowIdx += 1) {
          const tr = bodyRows[rowIdx];
          const fiberData = readFiberRowData(tr);
          if (fiberData && (fiberData.goodsName || fiberData.skc || fiberData.goodsId)) {
            const rankNum = Number(fiberData.rank) || ((pageIndex - 1) * pageSizeEstimate + rowIdx + 1);
            const domImgEl = tr.querySelector('img');
            const domImgUrl = domImgEl?.currentSrc || domImgEl?.getAttribute('src') || domImgEl?.getAttribute('data-src') || '';
            parsed.push({
              rank: rankNum,
              skc: fiberData.skc,
              goodsId: fiberData.goodsId ?? fiberData.goods_id,
              goodsName: fiberData.goodsName ?? fiberData.goods_name,
              imgUrl: fiberData.imgUrl ?? fiberData.goodsImg ?? (domImgUrl || undefined),
              cateInfo: fiberData.cateInfo,
              relatedSearchWordList: fiberData.relatedSearchWordList,
              rankIncrease: fiberData.rankIncrease,
              priceUsd: fiberData.priceUsd ?? fiberData.salePriceUsd ?? fiberData.salePrice,
              reviewCount: fiberData.commentNum ?? fiberData.reviewCount ?? 0,
            });
            continue;
          }
          const tdList = Array.from(tr.querySelectorAll('td'));
          if (tdList.length < 2) continue;
          const rankCellText = clean(tdList[0]?.textContent);
          // 1-3 名常以奖牌图标显示，td[0] 只含「上升1名」等涨跌文案，不能把涨跌幅当成 rank。
          const pureRankMatch = /^(\\d+)$/.exec(rankCellText);
          const rankNum = pureRankMatch
            ? Number(pureRankMatch[1])
            : ((pageIndex - 1) * pageSizeEstimate + rowIdx + 1);
          const imgEl = tr.querySelector('img');
          const img = imgEl?.getAttribute('src') || imgEl?.getAttribute('data-src') || '';
          const linkEl = tr.querySelector('a[href]');
          const rawHref = linkEl?.getAttribute('href') || '';
          const url = /\\.(?:jpg|jpeg|png|webp)(?:\\?|$)/i.test(rawHref) ? '' : rawHref;
          const idMatch = url.match(/-p-(\\d+)/) || clean(tr.textContent).match(/\\b(\\d{7,})\\b/);
          const titleCell = tdList.find((td) => td.querySelector('img')) || tdList[1];
          const title = clean(titleElText(titleCell) || imgEl?.getAttribute('alt') || '');
          const cateIdx = headerCells.findIndex((h) => /类目|category/i.test(h));
          const kwIdx = headerCells.findIndex((h) => /热搜词原文|search term|keyword/i.test(h));
          const kwCell = kwIdx >= 0 ? tdList[kwIdx] : null;
          const keywordSpans = kwCell
            ? Array.from(kwCell.querySelectorAll('span, a, div'))
                .map((el) => clean(el.textContent))
                .filter((text, i, arr) => text && text.length < 60 && arr.indexOf(text) === i)
            : [];
          const priceIdx = headerCells.findIndex((h) => /price|价格|售价/i.test(h));
          const reviewIdx = headerCells.findIndex((h) => /review|comment|评论/i.test(h));
          const trendIdx = headerCells.findIndex((h) => /trend|growth|销量|热度|飙升/i.test(h));
          parsed.push({
            rank: rankNum,
            productId: idMatch ? idMatch[1] : '',
            url,
            title,
            mainImageUrl: img,
            category: cateIdx >= 0 ? clean(tdList[cateIdx]?.textContent) : '',
            priceUsd: priceIdx >= 0 ? clean(tdList[priceIdx]?.textContent) : '',
            reviewCount: reviewIdx >= 0 ? clean(tdList[reviewIdx]?.textContent) : 0,
            keywords: keywordSpans,
            salesTrend: trendIdx >= 0 ? clean(tdList[trendIdx]?.textContent) : rankCellText,
          });
        }
        if (parsed.length > 0) return parsed;
      }
      return [];
    };

    function titleElText(cell) {
      if (!cell) return '';
      const clone = cell.cloneNode(true);
      clone.querySelectorAll('.soui-tag, [class*="tag"]').forEach((n) => n.remove());
      return clean(clone.textContent);
    }

    const ensureMarketRankingFilters = async () => {
      // 1. 切换到「热销排行」Tab
      const tabCandidates = Array.from(
        document.querySelectorAll('[role="tab"], .soui-tabs-tab, .el-tabs__item, button, a, div'),
      );
      const targetTab =
        tabCandidates.find((el) => isVisible(el) && clean(el.textContent) === '热销排行') ||
        tabCandidates.find(
          (el) => isVisible(el) && /^(?:热销排行|热销商品|trending products)$/i.test(clean(el.textContent)),
        );
      if (targetTab) {
        const cls = String(targetTab.className || '');
        const selected =
          targetTab.getAttribute?.('aria-selected') === 'true' || /active|selected/i.test(cls);
        if (!selected) {
          targetTab.click?.();
          await sleep(1200);
        }
      }

      // 2. 确认站点为 shein-us
      const selectControls = Array.from(
        document.querySelectorAll('.soui-select, .el-select, [role="combobox"], select'),
      ).filter(isVisible);
      const siteSelect = selectControls.find((el) => {
        const text = clean(el.textContent);
        const rowText = clean(el.parentElement?.textContent || '');
        return (/shein-/i.test(text) || /^站点/.test(rowText)) && !/条|页|page/i.test(text);
      });
      if (siteSelect && !/shein-us/i.test(clean(siteSelect.textContent))) {
        siteSelect.click?.();
        await sleep(300);
        const usOpt = Array.from(
          document.querySelectorAll('.soui-select-option, [role="option"], .el-select-dropdown__item, li, option'),
        ).find((el) => isVisible(el) && /shein-us/i.test(clean(el.textContent)));
        if (usOpt) {
          usOpt.click?.();
          await sleep(1000);
        } else {
          document.body?.click?.();
          await sleep(200);
        }
      }

      // 3. 确认类目为目标类目（如「女士鞋子」，不能停留在「鞋子」）
      const getCategoryControl = () =>
        Array.from(document.querySelectorAll('.soui-cascader, .el-cascader')).find((el) => {
          if (!isVisible(el)) return false;
          const text = clean(el.textContent);
          const rowText = clean(el.parentElement?.textContent || '');
          return (/类目/.test(rowText) || /cascader/i.test(String(el.className || ''))) && !/条|页|page/i.test(text);
        });
      const getSelectedTags = (ctrl) =>
        ctrl
          ? Array.from(ctrl.querySelectorAll('.soui-cascader-tag'))
            .map((t) => clean(t.textContent))
            .filter((t) => t && t !== '+')
          : [];
      const hasTargetCategory = (ctrl) => {
        const tags = getSelectedTags(ctrl);
        if (tags.length > 0) {
          return tags.some((tag) => categoryTargets.some((label) => tag === label || tag.includes(label)));
        }
        const text = clean(ctrl?.textContent || '');
        return categoryTargets.some((label) => text.includes(label));
      };
      const categoryControl = getCategoryControl();
      if (categoryControl && !hasTargetCategory(categoryControl)) {
        const prevRows = readVisibleGoodsRows(1, 10);
        const prevSig = prevRows[0] ? clean(prevRows[0].skc || prevRows[0].goodsId || prevRows[0].productId || prevRows[0].title || prevRows[0].goodsName || '') : '';
        const openCascader = async () => {
          const targets = [
            categoryControl.querySelector('input'),
            categoryControl.querySelector('.soui-cascader-result'),
            categoryControl.querySelector('.soui-cascader-result-wrapper'),
            categoryControl,
          ].filter(Boolean);
          for (const t of targets) {
            t.dispatchEvent?.(new PointerEvent('pointerdown', { bubbles: true }));
            t.dispatchEvent?.(new MouseEvent('mousedown', { bubbles: true }));
            t.focus?.();
            t.dispatchEvent?.(new PointerEvent('pointerup', { bubbles: true }));
            t.dispatchEvent?.(new MouseEvent('mouseup', { bubbles: true }));
            t.click?.();
            await sleep(250);
            if (document.querySelector('.soui-cascader-picker-wrapper-show')) return true;
          }
          return false;
        };
        await openCascader();
        const getMenuItems = () => {
          const picker = document.querySelector('.soui-cascader-picker-wrapper-show');
          if (picker) {
            return Array.from(picker.querySelectorAll('.soui-cascader-option-inner, .soui-cascader-option')).filter(isVisible);
          }
          return Array.from(document.querySelectorAll('.soui-cascader-option-inner, .soui-cascader-menu-item, .soui-cascader-node, .el-cascader-node, .soui-select-option, [role="menuitem"], [role="option"], li')).filter(isVisible);
        };
        const findTargetNode = () =>
          getMenuItems().find((el) => categoryTargets.some((label) => clean(el.textContent) === label));
        let targetNode = findTargetNode();
        if (!targetNode && Array.isArray(categoryPath) && categoryPath.length > 1) {
          for (const levelAliases of categoryPath.slice(0, -1)) {
            const parentNode = getMenuItems().find((el) => levelAliases.some((label) => clean(el.textContent).toLowerCase() === label.toLowerCase()));
            if (parentNode) {
              parentNode.dispatchEvent?.(new MouseEvent('mouseenter', { bubbles: true }));
              parentNode.dispatchEvent?.(new MouseEvent('mouseover', { bubbles: true }));
              parentNode.click?.();
              await sleep(400);
            }
          }
          targetNode = findTargetNode();
        }
        if (targetNode) {
          targetNode.click?.();
          await sleep(600);
        }
        const confirmBtn = Array.from(document.querySelectorAll('button')).find(
          (el) => isVisible(el) && /^(?:确定|确认|OK|Confirm)$/i.test(clean(el.textContent)),
        );
        if (confirmBtn) {
          confirmBtn.click?.();
          await sleep(600);
        } else {
          document.body?.click?.();
          await sleep(400);
        }
        const switched = await waitUntil(() => hasTargetCategory(getCategoryControl()), 5000);
        if (!switched) {
          const currentCtrl = getCategoryControl();
          const currentTags = getSelectedTags(currentCtrl);
          return {
            ok: false,
            code: 'category_switch_failed',
            reason: 'Failed to switch SHEIN trending products category to ' + categoryTargets[0] + ' (current: ' + (currentTags.join('/') || clean(currentCtrl?.textContent || '') || 'unknown') + ').',
          };
        }
        await sleep(800);
        await waitUntil(() => {
          const rows = readVisibleGoodsRows(1, 10);
          if (rows.length === 0) return false;
          if (!prevSig) return true;
          return clean(rows[0].skc || rows[0].goodsId || rows[0].productId || rows[0].title || rows[0].goodsName || '') !== prevSig;
        }, 10000);
      }
      return { ok: true };
    };

    try {
      const filterResult = await ensureMarketRankingFilters();
      if (filterResult && filterResult.ok === false) {
        return JSON.stringify(filterResult);
      }
      await waitUntil(() => readVisibleGoodsRows(1, 10).length > 0, 15000);
      const collected = new Map();
      const findPagerButton = (pageNum) => {
        const target = String(pageNum);
        const selectors = ['.soui-pagination-button-item', '.soui-pagination-item', '.el-pager li', 'button, a'];
        for (const sel of selectors) {
          const match = Array.from(document.querySelectorAll(sel))
            .find((el) => isVisible(el) && clean(el.textContent) === target);
          if (match) return match;
        }
        return null;
      };

      const goToPageOne = async () => {
        const currentRows = readVisibleGoodsRows(1, 10);
        if (currentRows.length > 0 && currentRows[0].rank === 1) return;
        const pageOneBtn = findPagerButton(1);
        if (pageOneBtn) {
          pageOneBtn.click();
          await sleep(800);
          await waitUntil(() => {
            const rows = readVisibleGoodsRows(1, 10);
            return rows.length > 0 && rows[0].rank === 1;
          }, 8000);
        }
      };

      const pageSizeSelect = Array.from(document.querySelectorAll('.soui-pagination-size-list .soui-select, .el-pagination__sizes, .soui-select, select'))
        .find((el) => isVisible(el) && /\\d+\\s*(?:条|items?)?\\s*\\/\\s*(?:页|page)/i.test(clean(el.textContent)));
      if (pageSizeSelect) {
        const curMatch = clean(pageSizeSelect.textContent).match(/(\\d+)\\s*(?:条|items?)?\\s*\\/\\s*(?:页|page)/i);
        const currentPageSize = curMatch ? Number(curMatch[1]) : 10;
        if (currentPageSize < 100) {
          pageSizeSelect.click();
          await sleep(300);
          const sizeOptions = Array.from(document.querySelectorAll('.soui-select-option, [role="option"], .el-select-dropdown__item, li, option'))
            .map((el) => {
              if (!isVisible(el)) return null;
              const m = clean(el.textContent).match(/^(\\d+)(?:\\s*(?:条|items?)?\\s*\\/\\s*(?:页|page))?$/i);
              const size = m ? Number(m[1]) : 0;
              return size >= 10 && size <= 200 ? { el, size } : null;
            })
            .filter(Boolean)
            .sort((a, b) => b.size - a.size);
          const bestOpt = sizeOptions[0];
          if (bestOpt && bestOpt.size > currentPageSize) {
            bestOpt.el.click();
            await sleep(1000);
            await waitUntil(() => readVisibleGoodsRows(1, bestOpt.size).length > 0, 8000);
          } else {
            document.body?.click();
            await sleep(200);
          }
        }
      }

      await goToPageOne();
      const firstPageRows = readVisibleGoodsRows(1, 100);
      const pageSize = Math.max(1, firstPageRows.length || 10);
      const pagesNeeded = Math.ceil(limit / pageSize);
      for (const row of firstPageRows) {
        if (row.rank <= limit && !collected.has(row.rank)) collected.set(row.rank, row);
      }

      for (let pageIndex = 2; pageIndex <= pagesNeeded && collected.size < limit; pageIndex += 1) {
        const pagerBtn = findPagerButton(pageIndex);
        if (!pagerBtn) break;
        pagerBtn.click();
        await sleep(1200);
        const expectedFirstRank = (pageIndex - 1) * pageSize + 1;
        await waitUntil(() => {
          const rows = readVisibleGoodsRows(pageIndex, pageSize);
          return rows.length > 0 && rows[0].rank === expectedFirstRank;
        }, 8000);
        const rows = readVisibleGoodsRows(pageIndex, pageSize);
        for (const row of rows) {
          if (row.rank <= limit && !collected.has(row.rank)) collected.set(row.rank, row);
        }
      }

      const domRows = Array.from(collected.values()).sort((a, b) => a.rank - b.rank);
      const items = domRows.length > 0 ? domRows : capturedItems.slice(0, limit);
      const siteText = clean(document.body?.innerText || '').slice(0, 1500);
      const periodMatch = siteText.match(/(\\d{4}[-/]\\d{2}[-/]\\d{2}\\s*[~-]\\s*\\d{4}[-/]\\d{2}[-/]\\d{2})/);
      const matchedCategory = categoryTargets.find((label) => siteText.includes(label)) || categoryTargets[0];

      return JSON.stringify({
        ok: true,
        site: 'US',
        categoryLabel: matchedCategory,
        statisticsPeriod: periodMatch ? periodMatch[1] : 'Current Window',
        collectedAt: new Date().toISOString(),
        items,
      });
    } finally {
      window.fetch = origFetch;
      XMLHttpRequest.prototype.open = origOpen;
      XMLHttpRequest.prototype.send = origSend;
    }
  })()`;
}

const SHEIN_DEFAULT_IMAGE_HOST = "img.ltwebstatic.com";

function normalizeSellerImageUrl(value: unknown): string {
  const text = cleanText(value);
  if (!text) return "";
  if (text.startsWith("//")) return `https:${text}`;
  if (/^http:\/\//i.test(text)) return `https://${text.slice(7)}`;
  if (/^\/?(?:images\d*_pi|images\d*\/)/i.test(text)) {
    return `https://${SHEIN_DEFAULT_IMAGE_HOST}/${text.replace(/^\/+/, "")}`;
  }
  return text;
}

function parsePriceUsd(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  const match = cleanText(value).replace(/,/g, "").match(/\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function parseOptionalInt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.trunc(value));
  const match = cleanText(value).match(/\d+/);
  return match ? Math.max(0, Number(match[0])) : 0;
}
