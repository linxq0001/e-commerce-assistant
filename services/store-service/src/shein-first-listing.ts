import { validPadGroups } from "@commerce/publishing-contracts";
import type { FirstListingAction, FirstListingObservation, FirstListingTarget } from "@commerce/publishing-contracts";

export interface FirstListingListRow {
  spu: string;
  quoteCents?: number;
  quoteStatus?: FirstListingObservation["quoteStatus"];
  pendingListing: boolean;
  canRecolor: boolean;
  canList: boolean;
  listed: boolean;
  quoteSkcs?: string[];
}

export type FirstListingPage = "发布记录" | "已发布商品" | "新品议价待办" | "待上线" | "已上架" | "全部";
export type FirstListingRowAction = "recolor" | "price" | "hold_listing" | "list" | "inspect_shelf";

export interface NegotiationTicket {
  spu: string;
  id: string;
  skc: string;
  color: string;
  status?: "actionable" | "accepted" | "rejected";
  items: Array<{ skuId?: string; size: number | null; amountCents: number | null }>;
}

export function uniformFirstListingQuote(target: FirstListingTarget, tickets: NegotiationTicket[]): number | undefined {
  const normalize = (value: string | undefined) => value?.replace(/[\s\u00a0]+/g, "").replace(/色$/, "").toLowerCase() ?? "";
  const expected = target.skus.map(({ color, size }) => `${normalize(color)}:${size}`);
  const actual = tickets.flatMap((ticket) => ticket.items.map(({ skuId, size, amountCents }) => ({
    key: `${normalize(ticket.color)}:${size}`, skuId, amountCents,
  })));
  if (!target.skus.length || tickets.some(({ spu }) => spu !== target.spu)
    || new Set(tickets.map(({ skc }) => skc)).size !== tickets.length
    || new Set(tickets.map(({ id }) => id)).size !== tickets.length
    || target.skus.some(({ color, size }) => !normalize(color) || !Number.isInteger(size))
    || actual.length !== expected.length || new Set(expected).size !== expected.length
    || actual.some(({ skuId, amountCents }) => !skuId || amountCents === null || !Number.isSafeInteger(amountCents))
    || new Set(actual.map(({ skuId }) => skuId)).size !== actual.length
    || expected.some((key) => actual.filter((item) => item.key === key).length !== 1)) return undefined;
  const amounts = [...new Set(actual.map(({ amountCents }) => amountCents))];
  return amounts.length === 1 ? amounts[0] ?? undefined : undefined;
}

export function markFirstListingTabScript(tab: FirstListingPage): string {
  return `(() => {
    const text = (element) => (element.innerText || element.getAttribute('aria-label') || '').trim();
    const visible = (element) => element.getClientRects().length && element.getAttribute('aria-disabled') !== 'true';
    const expected = ${JSON.stringify(tab === "待上线" ? ["待上线", "待上架"] : [tab])};
    const matches = [...document.querySelectorAll('button, a, [role="tab"], [role="button"], .soui-tabs-tab, .so-tabs-nav-item')]
      .filter((element) => visible(element) && expected.includes(text(element).replace(/\\s*(?:[（(]\\d+[）)]|\\d+)$/, '')));
    const candidates = matches.filter((element) => !matches.some((other) => other !== element && element.contains(other)));
    if (candidates.length !== 1) return JSON.stringify({ marked: false });
    document.querySelectorAll('[data-commerce-first-listing-tab]').forEach((node) => node.removeAttribute('data-commerce-first-listing-tab'));
    const active = candidates[0].getAttribute('data-soui-state') === 'active'
      || candidates[0].getAttribute('aria-selected') === 'true';
    if (!active) candidates[0].click();
    return JSON.stringify({ found: true });
  })()`;
}

export function searchFirstListingScript(productCode: string): string {
  return `(async () => {
    const content = document.querySelector('#LAYOUT_CONTENT') || document.querySelector('main');
    if (!content) return JSON.stringify({ marked: false });
    const inputs = [...content.querySelectorAll('input[placeholder^="请输入供方货号"]')]
      .filter((node) => node.getClientRects().length && !node.disabled);
    const buttons = [...content.querySelectorAll('button')]
      .filter((node) => node.getClientRects().length && !node.disabled && node.innerText.trim() === '搜索');
    if (inputs.length !== 1 || buttons.length !== 1) return JSON.stringify({ marked: false });
    const expected = ${JSON.stringify(productCode)};
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(inputs[0], expected);
    inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
    inputs[0].dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    if (!inputs[0].isConnected || inputs[0].value !== expected || !buttons[0].isConnected) return JSON.stringify({ marked: false });
    buttons[0].click();
    return JSON.stringify({ marked: true });
  })()`;
}

/** Read or mark a single product row. Batch controls and whole-page text are outside the identity boundary. */
export function firstListingRowScript(
  target: FirstListingTarget, page: FirstListingPage, action?: FirstListingRowAction,
): string {
  return `(() => {
    const target = ${JSON.stringify(target)};
    const page = ${JSON.stringify(page)};
    const action = ${JSON.stringify(action ?? null)};
    const content = document.querySelector('#LAYOUT_CONTENT') || document.querySelector('main');
    if (!content) return JSON.stringify(null);
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const activeTabs = [...document.querySelectorAll('.soui-tabs-tab[data-soui-state="active"]')]
      .map((tab) => normalize(tab.innerText).replace(/\\s*\\d+$/, ''));
    if (page !== '新品议价待办' && !activeTabs.includes(page)
      && !(page === '待上线' && activeTabs.includes('待上架'))) return JSON.stringify(null);
    const visible = (element) => element.getClientRects().length > 0;
    const enabled = (element) => visible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true';
    const rows = [...content.querySelectorAll('tr, [role="row"], [class*="productRow"], [class*="productCard"]')]
      .filter(visible).flatMap((row) => {
        const text = normalize(row.innerText);
        const spus = [...text.matchAll(/\\bSPU\\s*[:：]\\s*([A-Za-z0-9_-]+)/gi)].map((match) => match[1]);
        for (const link of row.querySelectorAll('a[href]')) {
          const id = /\\/commoditiesInfo\\/edit\\/([A-Za-z0-9_-]+)/.exec(link.getAttribute('href') || '')?.[1];
          if (id) spus.push(id);
        }
        const ids = [...new Set(spus)];
        const codes = [...text.matchAll(/(?:供方货号|商品货号|货号)\\s*[:：]\\s*([^\\s]+)/g)].map((match) => match[1]);
        if (ids.length !== 1 || (target.spu && ids[0] !== target.spu) || codes.some((code) => code !== target.productCode)) return [];
        if (!codes.includes(target.productCode) && !target.spu) return [];
        if (page === '发布记录' && row.cells?.[6]?.innerText.trim() !== '新增') return [];
        if (!target.spu) {
          // 初次发现需要新近的提交证据，防止接管同货号旧商品。
          const labels = [...text.matchAll(/(?:提交时间|发布时间)\\s*[:：]\\s*(\\d{4}[-/]\\d{2}[-/]\\d{2}[ T]\\d{2}:\\d{2}:\\d{2})/g)];
          const recordDate = page === '发布记录' && row.cells?.[6]?.innerText.trim() === '新增'
            && /^SPMP[A-Z0-9]+$/.test(row.cells?.[1]?.innerText.trim() || '') ? row.cells[7]?.innerText.trim() : '';
          const raw = labels.length === 1 ? labels[0][1] : recordDate;
          const offset = /UTC([+-])(\\d{1,2})(?::(\\d{2}))?/.exec((document.body?.innerText || '').slice(0, 400));
          const timezone = offset ? offset[1] + offset[2].padStart(2, '0') + ':' + (offset[3] || '00') : '';
          const submittedAt = timezone ? Date.parse((raw || '').replaceAll('/', '-').replace(' ', 'T') + timezone) : NaN;
          const timestampMatches = Math.abs(Date.parse(target.submittedAt) - submittedAt) <= 15 * 60_000;
          if (!timestampMatches) return [];
        }
        return [{ row, text, spu: ids[0] }];
      });
    const matches = rows.filter(({ row }) => !rows.some((other) => other.row !== row && row.contains(other.row)));
    if (matches.length !== 1) return JSON.stringify(null);
    const { row, text, spu } = matches[0];
    const actions = (labels) => [...row.querySelectorAll('button, a, [role="button"]')]
      .filter((button) => enabled(button) && labels.includes(normalize(button.innerText || button.getAttribute('aria-label'))));
    const amounts = [...text.matchAll(/(?:整款核价|整款平台核定价)\\s*[:：]?\\s*(?:USD\\s*\\$?\\s*|\\$\\s*)(\\d+)(?:\\.(\\d{1,2}))?(?![\\d.,])/g)]
      .map(([, whole, fraction = '']) => Number(whole) * 100 + Number(fraction.padEnd(2, '0')));
    const uniquePrices = [...new Set(amounts)];
    const quoteCents = uniquePrices.length === 1 && Number.isSafeInteger(uniquePrices[0]) ? uniquePrices[0] : undefined;
    const pendingListing = page === '待上线' && /(?:^|[\\s：:])(?:待上线|待上架)(?:[\\s：:]|$)/.test(text);
    const listed = page === '已上架' && /(?:^|[\\s：:])(?:已上架|销售中)(?:[\\s：:]|$)/.test(text);
    const recolor = pendingListing ? actions(['复色', '编辑/复色']) : [];
    const shelf = pendingListing || listed ? actions(['上下架']) : [];
    const price = pendingListing ? [...row.querySelectorAll('button[data-apmclick$="成本修改"]')].filter(enabled) : [];
    const skcs = [...new Set([...text.matchAll(/\\bSKC\\s*[:：]\\s*([A-Za-z0-9_-]+)/gi)].map((match) => match[1]))];
    const quoteSkcs = page === '发布记录' && (actions(['去确认价格']).length > 0 || target.quoteTicketId) ? skcs : undefined;
    const releaseStatus = page === '发布记录' ? row.cells?.[4]?.innerText.trim() : undefined;
    const quoteStatus = /已拒绝议价|已放弃上新/.test(text) ? 'rejected'
      : /^(已通过|审核通过)$/.test(releaseStatus || '') || /核价通过|已接受核价|已接受报价/.test(text) ? 'accepted' : undefined;
    if (action) {
      const chosen = action === 'recolor' ? recolor : action === 'price' ? price
        : action === 'inspect_shelf' || pendingListing ? shelf : [];
      if (chosen.length !== 1) return JSON.stringify(null);
      document.querySelectorAll('[data-commerce-first-listing-row-action]').forEach((node) => node.removeAttribute('data-commerce-first-listing-row-action'));
      chosen[0].setAttribute('data-commerce-first-listing-row-action', 'true');
    }
    return JSON.stringify({ spu, quoteCents, quoteStatus, pendingListing, quoteSkcs,
      canRecolor: recolor.length === 1, canList: pendingListing && shelf.length === 1, listed });
  })()`;
}

export function firstListingEditorScript(target: FirstListingTarget, mode: "read" | "mark-pad" | "restore", padId?: string): string {
  return `(() => {
    const expected = ${JSON.stringify(target)};
    const mode = ${JSON.stringify(mode)};
    const padId = ${JSON.stringify(padId ?? null)};
    const normalize = (value) => String(value || '').replace(/\\s+/g, '').replace(/色$/, '').toLowerCase();
    const params = new URLSearchParams(location.hash.split('?')[1] || '');
    const spu = /\\/commoditiesInfo\\/edit\\/([A-Za-z0-9_-]+)/.exec(location.hash)?.[1]
      || (location.hash.startsWith('#/spmp/commoditiesInfo?') && params.get('mode') === 'edit' ? params.get('spu_name') : null);
    const itemCode = document.querySelector('input[name="supplier_code"]')?.value?.trim()
      || /货号\\s*[:：]\\s*([^\\s]+)/.exec(document.body?.innerText || '')?.[1];
    if (!spu || spu !== expected.spu || itemCode !== expected.productCode) return JSON.stringify({ ok: false });
    const images = (row) => [...(row.children[2]?.querySelectorAll('img') || [])].map((image) => {
      try {
        const url = new URL(image.currentSrc || image.src, location.href);
        return { image, id: url.protocol === 'https:' && url.origin !== location.origin ? url.pathname : '' };
      } catch { return { image, id: '' }; }
    });
    const media = [...document.querySelectorAll('#media_info tbody tr')];
    const galleries = expected.galleries.map((gallery) => {
      const matches = media.filter((row) => normalize(row.children[0]?.innerText?.split(/\\bSKC\\s*[:：]/i)[0]) === normalize(gallery.color));
      return { gallery, images: matches.length === 1 ? images(matches[0]) : [] };
    });
    const recolorMatches = ${validPadGroups(target.pads, target.galleries)} && galleries.length > 0 && galleries.every(({ gallery, images }) => {
      const final = gallery.platformImageIds.filter((id) => !expected.pads.some((pad) =>
        normalize(pad.color) === normalize(gallery.color) && pad.platformImageId === id));
      return final.length > 0 && images.length === final.length + (gallery.restoreFiles?.length || 0)
        && images.every(({ id }) => id && !expected.pads.some(p => p.platformImageId === id))
        && JSON.stringify(final) === JSON.stringify(images.slice(0, final.length).map(({ id }) => id));
    });
    if (mode === 'restore') {
      const matches = media.filter(row => normalize(row.children[0]?.innerText?.split(/\\bSKC\\s*[:：]/i)[0]) === normalize(padId));
      if (matches.length !== 1) return JSON.stringify({ ok: false });
      const ids = images(matches[0]).map(image => image.id);
      return JSON.stringify({ ok: ids.every(Boolean), row: media.indexOf(matches[0]) + 1, ids });
    }
    if (mode === 'mark-pad') {
      const pad = expected.pads.find(({ resourceId }) => resourceId === padId);
      const pictures = galleries.filter(({ gallery }) => normalize(gallery.color) === normalize(pad?.color))
        .flatMap(({ images, gallery }) => {
          if (!pad?.resourceId.startsWith('library:')) return images.filter(({ id }) => id && id === pad?.platformImageId);
          const offset = expected.pads.filter(p => p.color === pad.color).findIndex(p => p.resourceId === padId);
          return offset >= 0 && JSON.stringify(images.map(i => i.id)) === JSON.stringify(gallery.platformImageIds.slice(offset))
            && images[0]?.id === pad.platformImageId ? [images[0]] : [];
        });
      if (pictures.length !== 1) return JSON.stringify({ ok: false });
      let wrapper = pictures[0].image.parentElement;
      while (wrapper && wrapper.tagName !== 'TD' && wrapper.querySelectorAll('img').length === 1) {
        const buttons = [...wrapper.querySelectorAll('button, [role="button"], [title], [aria-label], [class*="__closeBtn"]')]
          .filter((element) => /^(删除|移除|delete|remove)$/i.test(element.getAttribute('title')
            || element.getAttribute('aria-label') || (element.innerText || '').trim()) && !element.disabled
            || element.matches('[class*="__closeBtn"]') && element.querySelector('[data-icon-name="close"]'));
        if (buttons.length === 1) {
          document.querySelectorAll('[data-commerce-first-listing-pad]').forEach((node) => node.removeAttribute('data-commerce-first-listing-pad'));
          buttons[0].setAttribute('data-commerce-first-listing-pad', 'true');
          pictures[0].image.scrollIntoView({ block: 'center' });
          const rect = pictures[0].image.getBoundingClientRect();
          return JSON.stringify({ ok: true, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
        }
        wrapper = wrapper.parentElement;
      }
      return JSON.stringify({ ok: false });
    }
    return JSON.stringify({ ok: true, recolorMatches });
  })()`;
}

/** 复用平台库存维护的已知请求格式。商家 SKU 与平台 SKU 在当前 SPU 内逐条核对。 */
export function firstListingInventoryScript(target: FirstListingTarget, update = false): string {
  return `(async () => {
    const target = ${JSON.stringify(target)};
    const update = ${JSON.stringify(update)};
    const post = async (path, body) => {
      const response = await fetch('/spmp-api-prefix' + path, { method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error('platform-request-failed');
      return response.json();
    };
    let writing = false;
    const noChange = JSON.stringify({ state: 'not_applied', inventoryVerified: false, confirmedProduct: false });
    try {
      const [detail, inventory, warehouses] = await Promise.all([
        post('/spmp/product/get_product_detail', { embryo: false, spu_name: target.spu }),
        post('/spmp/product/inventory/query', { spu_name: target.spu }),
        post('/spmp/inventory/query_merchant_warehouse', {}),
      ]);
      if ([detail, inventory, warehouses].some((payload) => String(payload?.code) !== '0')
        || detail.info?.spu_name !== target.spu || detail.info?.supplier_code !== target.productCode) return noChange;
      const detailSkcs = Array.isArray(detail.info.skc_list) ? detail.info.skc_list : [];
      const detailSkus = detailSkcs.flatMap((skc) => skc.sku_list || []);
      const warehouseOptions = (Array.isArray(warehouses.info?.data) ? warehouses.info.data : [])
        .filter((warehouse) => warehouse?.warehouse_name?.trim() === target.warehouse && warehouse.warehouse_code);
      const skcs = Array.isArray(inventory.info?.skc_info) ? inventory.info.skc_info : [];
      const skuMatches = target.skus.map((desired) => ({ desired, matches: detailSkus.filter((sku) =>
        String(sku.supplier_sku ?? '').trim() === desired.storeSku) }));
      const safeToWrite = detail.info.on_way_document === false;
      const detailGalleries = detailSkcs.map((skc) => (skc.image_info?.image_info_list || [])
        .filter((image) => image.image_type === 1 || image.image_type === 2)
        .sort((a, b) => a.image_sort - b.image_sort).map((image) => {
          try { return new URL(image.image_url, document.baseURI).pathname; } catch { return ''; }
        }));
      const normalizeColor = (value) => String(value || '').replace(/\\s+/g, '').replace(/色$/, '').toLowerCase();
      const expectedGalleries = target.galleries.map((gallery) => gallery.platformImageIds.filter((id) =>
        !target.pads.some((pad) => normalizeColor(pad.color) === normalizeColor(gallery.color) && pad.platformImageId === id)));
      const recolorVerified = safeToWrite && ${validPadGroups(target.pads, target.galleries)} && expectedGalleries.length > 0
        && expectedGalleries.every((gallery, index) => gallery.length > 0 && detailGalleries.filter((ids) =>
          ids.length === gallery.length + (target.galleries[index].restoreFiles?.length || 0)
          && ids.every(Boolean) && JSON.stringify(ids.slice(0, gallery.length)) === JSON.stringify(gallery)).length === 1)
        && !detailGalleries.some((gallery) => target.pads.some((pad) => gallery.includes(pad.platformImageId)));
      const approvedCents = skuMatches.map(({ matches }) => {
        const price = matches[0]?.cost_info;
        if (matches.length !== 1 || price?.currency !== 'USD') return undefined;
        const amount = /^(\\d+)(?:\\.(\\d{1,2}))?$/.exec(String(price.cost_price ?? '').trim());
        return amount ? Number(amount[1]) * 100 + Number((amount[2] || '').padEnd(2, '0')) : undefined;
      });
      const skuMatchesOriginal = detailSkus.length === target.skus.length && skuMatches.every(({ matches }) =>
        matches.length === 1 && matches[0].sku_code) && new Set(detailSkus.map(sku => sku.sku_code)).size === detailSkus.length;
      const originalGallery = target.galleries.length > 0 && target.galleries.every(gallery =>
        detailGalleries.filter(ids => JSON.stringify(ids) === JSON.stringify(gallery.platformImageIds)).length === 1);
      const pricesVerified = recolorVerified && skuMatchesOriginal && skuMatches.every(({ desired }, index) => approvedCents[index] === desired.priceCents);
      const rowWithoutInventory = JSON.stringify({ state: 'not_applied', inventoryVerified: false,
        confirmedProduct: true, safeToWrite, recolorVerified, pricesVerified, skuMatchesOriginal, originalGallery });
      if (warehouseOptions.length !== 1 || skuMatches.some(({ matches }) => matches.length !== 1 || !matches[0].sku_code)
        || new Set(skuMatches.map(({ matches }) => matches[0].sku_code)).size !== target.skus.length) return rowWithoutInventory;
      const warehouseCode = warehouseOptions[0].warehouse_code;
      const changes = new Map();
      let zeroStock = true;
      for (const { desired, matches: [detailSku] } of skuMatches) {
        const locations = skcs.flatMap((skc) => (skc.sku_info || [])
          .filter((sku) => String(sku.sku_code) === String(detailSku.sku_code)).map((sku) => ({ skc, sku })));
        if (locations.length !== 1) return rowWithoutInventory;
        const { skc, sku } = locations[0];
        const stocks = (Array.isArray(sku.inventory_info) ? sku.inventory_info : [])
          .filter((item) => String(item.merchant_warehouse_code) === String(warehouseCode));
        if (stocks.length !== 1 || !skc.skc_code || !skc.skc_name || !sku.delivery_mode) return rowWithoutInventory;
        const amount = stocks[0].inventory_quantity ?? stocks[0].inventory_num;
        if (amount == null || String(amount).trim() === '') return rowWithoutInventory;
        const current = Number(amount);
        if (!Number.isSafeInteger(current) || current < 0) return rowWithoutInventory;
        if (current !== 0) zeroStock = false;
        if (current === desired.inventory) continue;
        const change = changes.get(skc.skc_code) || { skc_code: skc.skc_code, skc_name: skc.skc_name, sku_info: [] };
        change.sku_info.push({ sku_code: sku.sku_code, delivery_mode: sku.delivery_mode, warehouse_info_list: [{
          merchant_warehouse_code: warehouseCode, before_change_inventory_num: current, after_change_inventory_num: desired.inventory,
        }] });
        changes.set(skc.skc_code, change);
      }
      if (!update || changes.size === 0 || !pricesVerified) {
        return JSON.stringify({ state: 'not_applied', inventoryVerified: changes.size === 0,
          confirmedProduct: true, safeToWrite, recolorVerified, pricesVerified, zeroStock, skuMatchesOriginal, originalGallery });
      }
      writing = true;
      const result = await post('/spmp/product/inventory/update', { skc_info: [...changes.values()] });
      const errors = Array.isArray(result?.info?.data) ? result.info.data : [];
      return JSON.stringify({ state: String(result?.code) === '0' && !errors.length ? 'submitted' : 'unknown' });
    } catch {
      return writing ? JSON.stringify({ state: 'unknown' }) : noChange;
    }
  })()`;
}

export function markFirstListingConfirmationScript(action: Extract<FirstListingAction, "accept_quote" | "reject_quote">, spu: string, ticketId: string): string {
  const labels = action === "accept_quote" ? ["确定", "确定接受", "确认接受", "接受", "同意平台建议价"]
    : ["确定", "确定拒绝", "确认拒绝", "拒绝，放弃上新"];
  const phrase = action === "accept_quote" ? "同意平台建议价|接受.*建议价" : "拒绝，放弃上新|拒绝.*放弃上新";
  return `(() => {
    const dialogs = [...document.querySelectorAll('.soui-modal-panel,.so-modal-panel')].filter((node) => node.getClientRects().length);
    if (dialogs.length !== 1) return JSON.stringify({ marked: false });
    const text = dialogs[0].innerText;
    const code = /\\bSPU\\s*[:：]\\s*([A-Za-z0-9_-]+)/.exec(text)?.[1];
    const ticket = /议价单号\\s*[:：]\\s*([A-Za-z0-9_-]+)/.exec(text)?.[1];
    if ((code && code !== ${JSON.stringify(spu)}) || (ticket && ticket !== ${JSON.stringify(ticketId)}) || !/${phrase}/.test(text))
      return JSON.stringify({ marked: false });
    const buttons = [...dialogs[0].querySelectorAll('button,[role="button"]')].filter((node) =>
      !node.disabled && node.getClientRects().length && ${JSON.stringify(labels)}.includes(node.innerText.trim()));
    if (buttons.length !== 1) return JSON.stringify({ marked: false });
    buttons[0].setAttribute('data-commerce-first-listing-confirm', 'true');
    return JSON.stringify({ marked: true });
  })()`;
}

export function firstListingQuoteUrl(skc: string): string {
  const params = new URLSearchParams({ type: "1", id: "1", skc_name: skc, last_page: "page_commodities_list" });
  return `https://sso.geiwohuo.com/#/dpas/discuss-price/list?${params}`;
}

export function firstListingWarehouseScript(): string {
  return `(async () => {
    const response = await fetch('/spmp-api-prefix/spmp/inventory/query_merchant_warehouse', {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    if (!response.ok) return JSON.stringify({ known: false });
    const data = await response.json();
    if (String(data?.code) !== '0' || !Array.isArray(data?.info?.data)) return JSON.stringify({ known: false });
    return JSON.stringify({ known: true, exists: data.info.data
      .filter((warehouse) => warehouse?.warehouse_name?.trim() === '零界限-美东JFK' && warehouse.warehouse_code).length === 1 });
  })()`;
}

export function firstListingPriceDialogScript(target: FirstListingTarget, apply: boolean): string {
  return `(() => {
    const target = ${JSON.stringify(target)};
    const apply = ${JSON.stringify(apply)};
    const normalize = (text) => String(text || '').replace(/\\s+/g, '').replace(/色$/, '').toLowerCase();
    const panels = [...document.querySelectorAll('.soui-modal-panel')].filter((panel) => panel.getClientRects().length
      && panel.querySelector('.soui-modal-header-title')?.innerText.trim() === '商品价格');
    if (panels.length !== 1) return JSON.stringify({ ok: false });
    const panel = panels[0];
    if (/\\bSPU\\s*[:：]\\s*([A-Za-z0-9_-]+)/.exec(panel.innerText)?.[1] !== target.spu) return JSON.stringify({ ok: false });
    const planned = new Map(target.skus.map((sku) => [normalize(sku.color) + ':' + sku.size, sku.priceCents]));
    let color = '';
    const rows = [...panel.querySelectorAll('tbody tr')].filter((row) => row.getClientRects().length).map((row) => {
      const identity = row.cells[0]?.innerText || '';
      if (/\\bSKC\\s*[:：]/.test(identity)) {
        if (/供方货号\\s*[:：]\\s*([^\\s]+)/.exec(identity)?.[1] !== target.productCode) return null;
        color = normalize(identity.split(/\\bSKC\\s*[:：]/)[0]);
      }
      const size = [...row.cells].map((cell) => /^CN\\s*(\\d{2})$/i.exec(cell.innerText.trim())?.[1]).find(Boolean);
      const input = row.querySelector('input[placeholder="为空即为不调价"]');
      const previous = [...row.cells].map((cell) => /^USD\\s+(\\d+(?:\\.\\d{1,2})?)$/.exec(cell.innerText.trim())?.[1]).find(Boolean);
      const key = color + ':' + Number(size);
      const amount = planned.get(key);
      if (!color || !size || !input || input.disabled || input.readOnly || !previous || amount === undefined) return null;
      return { key, input, amount, previous: Math.round(Number(previous) * 100) };
    });
    if (planned.size !== target.skus.length || rows.length !== planned.size || rows.some((row) => !row)
      || new Set(rows.map((row) => row.key)).size !== planned.size) return JSON.stringify({ ok: false });
    if (rows.some((row) => row.amount > row.previous)) return JSON.stringify({ ok: false, reason: 'price-increase-requires-evidence' });
    const changes = rows.filter((row) => row.previous !== row.amount);
    if (!changes.length) return JSON.stringify({ ok: true, unchanged: true });
    if (!apply) return JSON.stringify({ ok: true });
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    changes.forEach(({ input, amount }) => {
      setter.call(input, (amount / 100).toFixed(2));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new Event('blur', { bubbles: true }));
    });
    if (changes.some(({ input, amount }) => !input.isConnected || Math.round(Number(input.value) * 100) !== amount)) return JSON.stringify({ ok: false });
    const confirm = [...panel.querySelectorAll('.soui-modal-footer button')].filter((button) => !button.disabled && button.innerText.trim() === '确定');
    if (confirm.length !== 1) return JSON.stringify({ ok: false });
    confirm[0].setAttribute('data-commerce-first-listing-price-submit', 'true');
    return JSON.stringify({ ok: true, ready: true });
  })()`;
}

export function firstListingShelfDialogScript(target: FirstListingTarget, desired?: boolean): string {
  return `(() => {
    const target = ${JSON.stringify(target)};
    const desired = ${JSON.stringify(desired ?? null)};
    const normalize = (text) => String(text || '').replace(/\\s+/g, '').replace(/色$/, '').toLowerCase();
    const panels = [...document.querySelectorAll('.soui-modal-panel')].filter((panel) => panel.getClientRects().length
      && panel.querySelector('.soui-modal-header-title')?.innerText.trim() === '上架状态');
    if (panels.length !== 1) return JSON.stringify({ ok: false });
    const panel = panels[0];
    if (/\\bSPU\\s*[:：]\\s*([A-Za-z0-9_-]+)/.exec(panel.innerText)?.[1] !== target.spu) return JSON.stringify({ ok: false });
    const close = [...panel.querySelectorAll('.soui-modal-footer button')].filter((button) => !button.disabled && button.innerText.trim() === '关闭');
    if (close.length === 1) close[0].setAttribute('data-commerce-first-listing-shelf-close', 'true');
    const expected = [...new Set(target.skus.map((sku) => normalize(sku.color)))];
    const rows = [...panel.querySelectorAll('tbody tr')].flatMap((row) => {
      const first = row.cells[0]?.innerText || '';
      const color = normalize(first.split(/\\bSKC\\s*[:：]/)[0]);
      const code = /供方货号\\s*[:：]\\s*([^\\s]+)/.exec(first)?.[1];
      const options = [...row.querySelectorAll('.soui-checkbox-wrapper')].filter((item) =>
        /^美国站(?:[（(].+[）)])?$/.test(item.querySelector('[data-soui-role="desc"]')?.innerText.replace(/\\s+/g, '') || ''));
      const input = options[0]?.querySelector('input[type="checkbox"]');
      if (!color || code !== target.productCode || !input || options.length !== 1) return [];
      const status = options[0].querySelector('[data-soui-role="desc"]').innerText.replace(/\\s+/g, '');
      const listed = /^美国站[（(](?:上架|已上架)[）)]$/.test(status) && input.checked;
      return [{ color, input, option: options[0], listed, enabled: !input.disabled && options[0].getAttribute('aria-disabled') !== 'true' }];
    });
    if (expected.includes('') || rows.length !== expected.length || expected.some((color) => rows.filter((row) => row.color === color).length !== 1)) {
      return JSON.stringify({ ok: false });
    }
    const held = rows.every(({ input }) => !input.checked);
    const enabled = rows.every((row) => row.enabled);
    const sellableColors = new Set(target.skus.filter((sku) => sku.inventory > 0).map((sku) => normalize(sku.color)));
    const anyListed = rows.some((row) => row.listed);
    const listed = sellableColors.size > 0 && rows.every((row) => !sellableColors.has(row.color) || row.listed);
    panel.querySelectorAll('[data-commerce-first-listing-site]').forEach((node) => node.removeAttribute('data-commerce-first-listing-site'));
    if (desired !== null && enabled) {
      const change = rows.find(({ input }) => input.checked !== desired);
      if (change) {
        const indicator = change.option.querySelector('[data-soui-role="checkbox-indicator"]');
        if (!indicator) return JSON.stringify({ ok: false });
        indicator.setAttribute('data-commerce-first-listing-site', 'true');
        return JSON.stringify({ ok: true, change: true });
      }
      const buttons = [...panel.querySelectorAll('.soui-modal-footer button')]
        .filter((button) => !button.disabled && button.innerText.trim() === '确定');
      if (buttons.length === 1) buttons[0].setAttribute('data-commerce-first-listing-shelf-submit', 'true');
      return JSON.stringify({ ok: true, ready: buttons.length === 1 });
    }
    return JSON.stringify({ ok: true, held, enabled, anyListed, listed });
  })()`;
}

export function firstListingQuoteScript(
  target: FirstListingTarget, skc: string, action?: "accept_quote" | "reject_quote", expectedQuote?: number, ticketId?: string,
): string {
  return `(() => {
    const target = ${JSON.stringify(target)};
    const skc = ${JSON.stringify(skc)};
    const action = ${JSON.stringify(action ?? null)};
    const expectedQuote = ${JSON.stringify(expectedQuote ?? null)};
    const ticketId = ${JSON.stringify(ticketId ?? null)};
    if (location.origin !== 'https://sso.geiwohuo.com' || !location.hash.startsWith('#/dpas/discuss-price/list?') ||
      new URLSearchParams(location.hash.split('?')[1]).get('skc_name') !== skc) return JSON.stringify(null);
    const norm = (text) => (text || '').replace(/\\s+/g, ' ').trim();
    const headings = [...document.querySelectorAll('thead th')].map((cell) => norm(cell.innerText));
    const infoColumn = headings.indexOf('基础信息');
    const priceColumn = headings.indexOf('平台建议价(USD)');
    const skuColumn = headings.indexOf('SKU信息');
    const statusColumn = headings.indexOf('状态');
    if ([infoColumn, priceColumn, skuColumn, statusColumn].some((index) => index < 0)) return JSON.stringify(null);
    const rows = [...document.querySelectorAll('tbody tr')].filter((row) => {
      if (!row.getClientRects().length) return false;
      const text = row.cells[infoColumn]?.innerText || '';
      return /\\bSKC\\s*[:：]\\s*([A-Za-z0-9_-]+)/.exec(text)?.[1] === skc
        && /\\bSPU\\s*[:：]\\s*([A-Za-z0-9_-]+)/.exec(text)?.[1] === target.spu
        && /供方货号\\s*[:：]\\s*([^\\s]+)/.exec(text)?.[1] === target.productCode;
    });
    if (rows.length !== 1) return JSON.stringify(null);
    const row = rows[0];
    const info = row.cells[infoColumn]?.innerText || '';
    const id = /议价单号\\s*[:：]\\s*([A-Za-z0-9_-]+)/.exec(info)?.[1];
    const color = /主规格\\s*[:：]\\s*([^\\n]+)/.exec(info)?.[1]?.trim();
    if (!id || !color || headings.length !== row.cells.length) return JSON.stringify(null);
    const values = (column) => [...(row.cells[column]?.firstElementChild?.children || [])].map((node) => node.innerText.trim());
    const skuRows = values(skuColumn);
    const amountRows = values(priceColumn);
    const parseAmount = (text) => {
      const amount = /^(\\d+)(?:\\.(\\d{1,2}))?$/.exec(text);
      return amount ? Number(amount[1]) * 100 + Number((amount[2] || '').padEnd(2, '0')) : null;
    };
    const items = skuRows.length === amountRows.length ? skuRows.map((item, index) => ({
      skuId: /\\bSKU\\s*[:：]\\s*([A-Za-z0-9_-]+)/.exec(item)?.[1],
      size: Number(/次规格\\s*[:：]\\s*CN\\s*(\\d{2})\\b/i.exec(item)?.[1]),
      amountCents: parseAmount(amountRows[index]),
    })) : [];
    const controls = (labels) => [...row.querySelectorAll('button,[role="button"],a')].filter((node) =>
      node.getClientRects().length && !node.disabled && node.getAttribute('aria-disabled') !== 'true'
      && labels.includes(norm(node.innerText)));
    const accept = controls(['同意平台建议价']);
    const reject = controls(['拒绝，放弃上新','拒绝,放弃上新','拒绝, 放弃上新']);
    const state = norm(row.cells[statusColumn]?.innerText);
    const status = state === '待确认' && accept.length === 1 && reject.length === 1 ? 'actionable'
      : /^(已拒绝议价|已放弃上新|不接受议价)$/.test(state) ? 'rejected'
      : /^(核价通过|已接受报价|接受议价)$/.test(state) ? 'accepted' : undefined;
    if (action) {
      if (status !== 'actionable' || id !== ticketId || !items.length || items.some((item) => item.amountCents !== expectedQuote)
        || [...document.querySelectorAll('.soui-modal-panel,.so-modal-panel')].some((node) => node.getClientRects().length)) return JSON.stringify(null);
      const button = action === 'accept_quote' ? accept[0] : reject[0];
      button.setAttribute('data-commerce-first-listing-row-action', 'true');
    }
    return JSON.stringify({ spu: target.spu, id, skc, color, status, items });
  })()`;
}
