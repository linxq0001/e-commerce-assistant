export function listOnlineProductsScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const bodyText = () => document.body?.innerText || '';
    const online = [...document.querySelectorAll('button,li,span,div')]
      .find((element) => normalize(element.textContent) === '已上架' && ![...element.children]
        .some((child) => normalize(child.textContent) === '已上架'));
    if (online) { online.click(); await wait(900); }
    try {
      const apiProducts = new Map();
      let apiExpectedCount;
      const body = {
        language: 'en',
        only_recommend_resell: false,
        only_spmb_copy_product: false,
        search_abandon_product: false,
        search_illegal: false,
        search_less_inventory: false,
        shelf_type: 'ON_SHELF',
        sort_type: 1,
        query_category_misplace: false,
        has_activity_skc: false,
        query_standard_confirm: false,
        query_visual_review_passed: false,
      };
      for (let page = 1; page <= 200; page += 1) {
        const response = await fetch('/spmp-api-prefix/spmp/product/list?page_num=' + page + '&page_size=100', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error('product-list:' + response.status);
        const payload = await response.json();
        if (String(payload?.code) !== '0') throw new Error('product-list-response');
        const rows = Array.isArray(payload?.info?.data) ? payload.info.data : [];
        const count = Number(payload?.info?.meta?.count);
        if (Number.isFinite(count)) apiExpectedCount = count;
        for (const row of rows) {
          const spu = String(row?.spu_name || '').trim();
          const skcs = Array.isArray(row?.skc_info_list) ? row.skc_info_list : [];
          const itemCode = String(row?.supplier_code || skcs
            .find((skc) => String(skc?.supplier_code || '').trim())?.supplier_code || '').trim();
          if (!spu || !itemCode) continue;
          const title = String(row?.product_name_multi || row?.product_name_en || row?.product_name_ch || '').trim();
          apiProducts.set(spu, { spu, itemCode, ...(title ? { title: title.slice(0, 300) } : {}) });
        }
        if (Number.isFinite(apiExpectedCount) && apiProducts.size >= apiExpectedCount) break;
        if (rows.length === 0) break;
      }
      if (Number.isFinite(apiExpectedCount) && apiProducts.size === apiExpectedCount) {
        return JSON.stringify({
          ok: true,
          expectedCount: apiExpectedCount,
          scannedAt: new Date().toISOString(),
          items: [...apiProducts.values()],
        });
      }
    } catch {
      // Older seller pages can lack this API shape; retain the rendered-list fallback below.
    }
    const countMatch = /共\\s*(\\d+)\\s*条/.exec(bodyText());
    const onlineCountMatch = /已上架\\s*(\\d+)/.exec(bodyText());
    const expectedCount = Number(countMatch?.[1] || onlineCountMatch?.[1]);
    if (!Number.isFinite(expectedCount)) {
      return JSON.stringify({ ok: false, reason: 'online-product-count-missing' });
    }
    const pageSizeControl = [...document.querySelectorAll('.so-select-inner,[class*="select"]')]
      .find((element) => /(?:每页|条\\s*\\/\\s*页)/.test(normalize(element.textContent)));
    if (pageSizeControl) {
      pageSizeControl.click();
      await wait(150);
      const pageSizeOptions = [...document.querySelectorAll('.so-select-option,[role="option"]')]
        .filter((option) => option.offsetWidth || option.offsetHeight)
        .map((option) => ({ option, size: Number(/\\d+/.exec(normalize(option.textContent))?.[0]) }))
        .filter((entry) => Number.isFinite(entry.size))
        .sort((left, right) => right.size - left.size);
      if (pageSizeOptions[0]) {
        pageSizeOptions[0].option.click();
        await wait(600);
      }
    }
    const products = new Map();
    const readRows = () => {
      const candidates = [...document.querySelectorAll('#LAYOUT_CONTENT *')]
        .filter((element) => {
          const text = String(element.innerText || element.textContent || '');
          if (!/SPU\\s*[：:]/.test(text) || !/货号\\s*[：:]/.test(text)) return false;
          return ![...element.children].some((child) => {
            const childText = String(child.innerText || child.textContent || '');
            return /SPU\\s*[：:]/.test(childText) && /货号\\s*[：:]/.test(childText);
          });
        });
      for (const candidate of candidates) {
        const text = normalize(candidate.innerText);
        const spu = /SPU\\s*[：:]\\s*([^\\s]+)/.exec(text)?.[1];
        const itemCode = /货号\\s*[：:]\\s*([^\\s]+)/.exec(text)?.[1];
        if (!spu || !itemCode) continue;
        const title = text.replace(/SPU\\s*[：:]\\s*[^\\s]+/, '').replace(/货号\\s*[：:]\\s*[^\\s]+/, '').trim();
        products.set(spu, { spu, itemCode, ...(title ? { title: title.slice(0, 300) } : {}) });
      }
    };
    const container = document.querySelector('#LAYOUT_CONTENT,main.shein-components_layout_layoutContent-3i46e')
      || document.scrollingElement;
    const scanCurrentPage = async () => {
      if (container) {
        container.scrollTop = 0;
        container.dispatchEvent(new Event('scroll', { bubbles: true }));
        await wait(150);
      }
      let stagnant = 0;
      for (let step = 0; step < 400 && products.size < expectedCount && stagnant < 6; step += 1) {
        const before = products.size;
        readRows();
        if (products.size === before) stagnant += 1; else stagnant = 0;
        if (container) {
          container.scrollTop = Math.min(
            Math.max(0, container.scrollHeight - container.clientHeight),
            container.scrollTop + Math.max(600, Math.floor(container.clientHeight * 0.8)),
          );
          container.dispatchEvent(new Event('scroll', { bubbles: true }));
        }
        await wait(300);
      }
      readRows();
    };
    const nextPage = () => [...document.querySelectorAll('button,[role="button"],li')]
      .find((element) => {
        const label = normalize(element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent);
        const className = String(element.className || '');
        const isNext = /^(下一页|next)$/i.test(label) || /pagination[^ ]*next|pagination-next|pager-next/i.test(className);
        const disabled = element.disabled || element.getAttribute('aria-disabled') === 'true' || /disabled/.test(className);
        return isNext && !disabled;
      });
    for (let page = 0; page < 200 && products.size < expectedCount; page += 1) {
      await scanCurrentPage();
      if (products.size >= expectedCount) break;
      const next = nextPage();
      if (!next) break;
      const before = products.size;
      next.click();
      for (let attempt = 0; attempt < 20 && products.size === before; attempt += 1) {
        await wait(150);
        readRows();
      }
    }
    return JSON.stringify({
      ok: products.size === expectedCount,
      expectedCount,
      scannedAt: new Date().toISOString(),
      items: [...products.values()],
      ...(products.size === expectedCount ? {} : { reason: 'online-product-list-incomplete:' + products.size + '/' + expectedCount }),
    });
  })()`;
}

export function readOnlineProductScript(spu: string, itemCode: string): string {
  return `(async () => {
    const expected = ${JSON.stringify({ spu, itemCode })};
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const valueOf = (input) => input ? String(input.value || '').trim() : undefined;
    const numberOf = (value) => { const number = Number(value); return Number.isFinite(number) ? number : undefined; };
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (document.querySelectorAll('.spmp_style__specValues--xvosvt9D').length >= 2) break;
      await wait(400);
    }
    const bodyText = document.body?.innerText || '';
    const locationHash = new URL(location.href).hash;
    const observedSpu = /SPU\\s*[：:]\\s*([^\\s]+)/.exec(bodyText)?.[1]
      || locationHash.match(/\\/commoditiesInfo\\/edit\\/([^?/#]+)/)?.[1]
      || locationHash.match(/[?&]spu_name=([^&]+)/)?.[1];
    const supplierCode = document.querySelector('input[name="supplier_code"]');
    const observedItemCode = valueOf(supplierCode) || /货号\\s*[：:]\\s*([^\\s]+)/.exec(bodyText)?.[1];
    if (decodeURIComponent(observedSpu || '') !== expected.spu || observedItemCode !== expected.itemCode) {
      return JSON.stringify({ ok: false, reason: 'product-identity-mismatch', observedSpu, observedItemCode });
    }
    const specGroups = [...document.querySelectorAll('.spmp_style__specValues--xvosvt9D')];
    if (specGroups.length < 2) return JSON.stringify({ ok: false, reason: 'product-spec-groups-missing' });
    const readSpecValues = (group) => [...group.querySelectorAll('.spmp_style__specValueItem--mHIth8aj')]
      .map((element) => normalize(element.innerText));
    const expectedColors = readSpecValues(specGroups[0])
      .filter((value) => value && !/^(请选择|请选择或自定义|调整顺序)$/.test(value) && !/新增|添加|add/i.test(value));
    const sizes = readSpecValues(specGroups[specGroups.length - 1]).filter((value) => /^CN\\d+$/i.test(value));
    const post = async (path, body) => {
      const response = await fetch('/spmp-api-prefix' + path, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(path + ':' + response.status);
      return response.json();
    };
    let detailResponse;
    let warehouseResponse;
    try {
      [detailResponse, warehouseResponse] = await Promise.all([
        post('/spmp/product/get_product_detail', { embryo: false, spu_name: expected.spu }),
        post('/spmp/inventory/query_merchant_warehouse', {}),
      ]);
    } catch (error) {
      return JSON.stringify({ ok: false, reason: 'product-detail-request-failed', detail: String(error?.message || error) });
    }
    if (String(detailResponse?.code) !== '0') {
      return JSON.stringify({ ok: false, reason: 'product-detail-response-failed' });
    }
    const detail = detailResponse?.info;
    if (detail?.spu_name !== expected.spu || detail?.supplier_code !== expected.itemCode) {
      return JSON.stringify({ ok: false, reason: 'product-detail-identity-mismatch' });
    }
    const skcs = [...(Array.isArray(detail?.skc_list) ? detail.skc_list : [])]
      .sort((left, right) => Number(left?.sort || 0) - Number(right?.sort || 0));
    if (!expectedColors.length || skcs.length !== expectedColors.length) {
      return JSON.stringify({ ok: false, reason: 'product-colors-incomplete', expected: expectedColors.length, observed: skcs.length });
    }
    const saleAttributeSortList = Array.isArray(detail?.sale_attribute_sort_list)
      ? detail.sale_attribute_sort_list : [];
    const positionalSizeOrder = saleAttributeSortList[specGroups.length - 1]?.in_order_attribute_value_id_list;
    const sizeAxisCandidates = saleAttributeSortList
      .filter((candidate) => Array.isArray(candidate?.in_order_attribute_value_id_list)
        && candidate.in_order_attribute_value_id_list.length === sizes.length)
      .map((candidate) => {
        const order = candidate.in_order_attribute_value_id_list;
        const ids = new Set(order.map(String));
        const score = skcs.reduce((total, skc) => {
          const values = new Set((Array.isArray(skc?.sku_list) ? skc.sku_list : []).flatMap((sku) =>
            (Array.isArray(sku?.sale_attribute_list) ? sku.sale_attribute_list : [])
              .map((attribute) => String(attribute?.attribute_value_id))
              .filter((value) => ids.has(value))));
          return total + values.size;
        }, 0);
        return { order, score };
      }).sort((left, right) => right.score - left.score);
    const sizeOrder = Array.isArray(positionalSizeOrder) && positionalSizeOrder.length === sizes.length
      ? positionalSizeOrder
      : sizeAxisCandidates.length === 1 ||
        sizeAxisCandidates[0]?.score > (sizeAxisCandidates[1]?.score ?? -1)
        ? sizeAxisCandidates[0]?.order : undefined;
    const cn32Index = sizes.findIndex((size) => size.toUpperCase() === 'CN32');
    const cn32ValueId = cn32Index >= 0 && Array.isArray(sizeOrder) ? sizeOrder[cn32Index] : undefined;
    if (cn32ValueId === undefined) return JSON.stringify({ ok: false, reason: 'cn32-attribute-missing' });
    const warehouseList = String(warehouseResponse?.code) === '0' && Array.isArray(warehouseResponse?.info?.data)
      ? warehouseResponse.info.data : [];
    const warehouseNameByCode = new Map(warehouseList
      .filter((warehouse) => warehouse?.warehouse_code)
      .map((warehouse) => [String(warehouse.warehouse_code), normalize(warehouse.warehouse_name)]));
    const colors = skcs.map((skc, index) => {
      const skuList = Array.isArray(skc?.sku_list) ? skc.sku_list : [];
      const sku = skuList.find((candidate) =>
        (Array.isArray(candidate?.sale_attribute_list) ? candidate.sale_attribute_list : [])
          .some((attribute) => String(attribute?.attribute_value_id) === String(cn32ValueId)));
      const stockList = Array.isArray(sku?.stock_info_list) ? sku.stock_info_list : [];
      const stockByCode = new Map(stockList
        .filter((stock) => stock?.merchant_warehouse_code)
        .map((stock) => [String(stock.merchant_warehouse_code), stock]));
      const warehouses = warehouseList.flatMap((warehouse) => {
        const stock = stockByCode.get(String(warehouse?.warehouse_code));
        const inventory = numberOf(stock?.inventory_num);
        return stock && inventory !== undefined ? [{ name: normalize(warehouse?.warehouse_name), inventory }] : [];
      });
      for (const stock of stockList) {
        const code = String(stock?.merchant_warehouse_code || '');
        if (code && warehouseNameByCode.has(code)) continue;
        const inventory = numberOf(stock?.inventory_num);
        const name = normalize(stock?.supplier_warehouse_name);
        if (name && inventory !== undefined) warehouses.push({ name, inventory });
      }
      return {
        color: expectedColors[index],
        skc: String(skc?.skc_name || ''),
        status: skuList.some((candidate) => Number(candidate?.mall_state) === 1) ? 'online' : 'offline',
        sizePackages: sizes.flatMap((size, sizeIndex) => {
          const valueId = Array.isArray(sizeOrder) ? sizeOrder[sizeIndex] : undefined;
          if (valueId === undefined) return [];
          const sizeSku = skuList.find((candidate) =>
            (Array.isArray(candidate?.sale_attribute_list) ? candidate.sale_attribute_list : [])
              .some((attribute) => String(attribute?.attribute_value_id) === String(valueId)));
          if (!sizeSku) return [];
          return [{
            size,
            package: {
              weightGrams: numberOf(sizeSku?.weight),
              dimensionsCm: {
                length: numberOf(sizeSku?.length),
                width: numberOf(sizeSku?.width),
                height: numberOf(sizeSku?.height),
              },
              unit: String(sizeSku?.length_unit || '').toLowerCase(),
            },
          }];
        }),
        ...(sku ? {
          cn32: {
            price: sku?.cost_info?.cost_price === undefined ? undefined : String(sku.cost_info.cost_price),
            package: {
              weightGrams: numberOf(sku?.weight),
              dimensionsCm: {
                length: numberOf(sku?.length),
                width: numberOf(sku?.width),
                height: numberOf(sku?.height),
              },
              unit: String(sku?.length_unit || '').toLowerCase(),
            },
            warehouses,
          },
        } : {}),
      };
    });
    const productStatus = detail?.on_way_document || /审核中|等待审核|待审核/.test(bodyText)
      ? 'reviewing' : detail?.is_publish === false || /已下架|下架中/.test(bodyText) ? 'offline' : 'online';
    return JSON.stringify({ ok: true, spu: expected.spu, itemCode: expected.itemCode, productStatus, sizes, colors });
  })()`;
}
