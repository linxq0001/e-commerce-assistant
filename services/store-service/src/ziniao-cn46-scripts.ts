import type {
  Cn46BackfillPlan,
  MaintenanceSubmissionResult,
} from "./store-browser.js";
import {
  readJsonResult,
  record,
  stringValue,
} from "./ziniao-bound-page-runner.js";

const cn46VirtualTableScanner = `
    const scanRows = async (root, visit) => {
      const candidates = [root, ...root.querySelectorAll('*')];
      const scrollable = candidates
        .filter((candidate) => candidate.scrollHeight > candidate.clientHeight + 4);
      const scroller = scrollable.find((candidate) =>
        candidate.getAttribute?.('data-soui-role') === 'scroll')
        || scrollable.sort((left, right) =>
          (right.scrollHeight - right.clientHeight) - (left.scrollHeight - left.clientHeight))[0];
      const rowSignature = () => [...root.querySelectorAll('tbody tr')]
        .map((row) => String(row.innerText || '')).join('\\u0001');
      const scrollTo = async (top) => {
        if (!scroller) return;
        const before = rowSignature();
        scroller.scrollTop = top;
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        for (let attempt = 0; attempt < 10; attempt += 1) {
          await wait(50);
          if (rowSignature() !== before) return;
        }
      };
      if (scroller) await scrollTo(0);
      let lastColor = '';
      let stagnant = 0;
      let bottomStable = 0;
      let lastSignature = '';
      for (let step = 0; step < 400; step += 1) {
        const rows = [...root.querySelectorAll('tbody tr')];
        const signature = rowSignature();
        for (const row of rows) {
          const texts = [...row.children].map((cell) => String(cell.innerText || '').replace(/\\s+/g, ' ').trim());
          const sizeIndex = texts.findIndex((text) => /^CN\\s*\\d+/i.test(text));
          const identityText = texts.slice(0, Math.max(sizeIndex, 0)).find((text) => text && !/^CN/i.test(text));
          const skc = /SKC\\s*[：:]\\s*([^\\s]+)/i.exec(identityText || '')?.[1] || '';
          const color = String(identityText || '').replace(/SKC\\s*[：:]\\s*[^\\s]+/i, '').trim();
          if (color) lastColor = color;
          const keepGoing = await visit({
            row,
            color: lastColor,
            skc,
            size: sizeIndex >= 0 ? texts[sizeIndex].replace(/\\s/g, '') : '',
          });
          if (keepGoing === false) return true;
        }
        if (!scroller) return true;
        const maximum = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        if (scroller.scrollTop >= maximum - 2) {
          bottomStable = signature === lastSignature ? bottomStable + 1 : 0;
          lastSignature = signature;
          if (bottomStable >= 3) return true;
          await wait(300);
          continue;
        }
        const before = scroller.scrollTop;
        lastSignature = signature;
        await scrollTo(Math.min(maximum,
          before + Math.max(200, Math.floor(scroller.clientHeight * 0.8))));
        if (scroller.scrollTop <= before) stagnant += 1; else stagnant = 0;
        if (stagnant >= 3) return false;
      }
      return false;
    };`;

export function markCn46SizePickerScript(plan: Cn46BackfillPlan): string {
  return `(() => {
    const plan = ${JSON.stringify(plan)};
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    document.querySelectorAll('[data-commerce-assistant-cn46-size-picker]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-cn46-size-picker'));
    const bodyText = document.body?.innerText || '';
    const hash = new URL(location.href).hash;
    const pageSpu = decodeURIComponent(/SPU\\s*[：:]\\s*([^\\s]+)/.exec(bodyText)?.[1]
      || hash.match(/\\/commoditiesInfo\\/edit\\/([^?/#]+)/)?.[1]
      || hash.match(/[?&]spu_name=([^&]+)/)?.[1] || '');
    const itemCode = document.querySelector('input[name="supplier_code"]')?.value
      || /货号\\s*[：:]\\s*([^\\s]+)/.exec(bodyText)?.[1];
    if (pageSpu !== plan.spu || String(itemCode || '').trim() !== plan.itemCode) {
      return JSON.stringify({ ok: false, reason: 'product-identity-mismatch' });
    }
    const groups = [...document.querySelectorAll('.spmp_style__specValues--xvosvt9D')];
    const items = [...(groups.at(-1)?.querySelectorAll('.spmp_style__specValueItem--mHIth8aj') || [])];
    const selectedSizes = items
      .map((element) => normalize(
        element.querySelector('.so-select-input[title]')?.getAttribute('title') || element.innerText,
      ))
      .filter(Boolean);
    if (selectedSizes.includes('cn46')) {
      return JSON.stringify({ ok: true, alreadyAdded: true });
    }
    const picker = items.at(-1)?.querySelector('.so-select-inner');
    if (!picker) return JSON.stringify({ ok: false, reason: 'size-control-missing' });
    picker.setAttribute('data-commerce-assistant-cn46-size-picker', 'true');
    picker.scrollIntoView({ block: 'center' });
    return JSON.stringify({ ok: true, marked: true });
  })()`;
}

export function markCn46BlockingPopoverScript(): string {
  return `(() => {
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '');
    document.querySelectorAll('[data-commerce-assistant-cn46-popover-close]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-cn46-popover-close'));
    const popover = [...document.querySelectorAll('.so-popover')]
      .find((element) => (element.offsetWidth || element.offsetHeight)
        && normalize(element.innerText).includes('为提升顾客购物体验'));
    const close = [...(popover?.querySelectorAll('button') || [])]
      .find((element) => normalize(element.innerText) === '关闭');
    if (!close) return JSON.stringify({ ok: true, clear: true });
    close.setAttribute('data-commerce-assistant-cn46-popover-close', 'true');
    close.scrollIntoView({ block: 'center' });
    return JSON.stringify({ ok: true, marked: true });
  })()`;
}

export function markCn46SizeGroupScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const group = [...document.querySelectorAll('.so-list.so-hidable-show li')]
        .find((element) => element.getAttribute('title') === '中国码单码'
          || normalize(element.textContent) === normalize('中国码单码'));
      if (group) {
        return JSON.stringify({ ok: true, marked: true });
      }
      await wait(200);
    }
    return JSON.stringify({ ok: false, reason: 'cn-size-group-missing' });
  })()`;
}

export function filterCn46SizeOptionsScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const keyword = 'CN46';
    const editors = [...document.querySelectorAll('#spec_info .so-select-input[contenteditable="true"]')]
      .filter((element) => element.offsetWidth || element.offsetHeight);
    const editable = editors.at(-1);
    if (!editable) return JSON.stringify({ ok: false, reason: 'cn46-filter-missing' });
    editable.focus();
    editable.textContent = keyword;
    try {
      editable.dispatchEvent(new InputEvent('input', { bubbles: true, data: keyword }));
    } catch {
      editable.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await wait(700);
    return JSON.stringify({ ok: true, filtered: true });
  })()`;
}

export function clearCn46SizeFilterScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const editors = [...document.querySelectorAll('#spec_info .so-select-input[contenteditable="true"]')]
      .filter((element) => element.offsetWidth || element.offsetHeight);
    const editable = editors.at(-1);
    if (!editable) return JSON.stringify({ ok: false, reason: 'cn46-filter-missing' });
    editable.focus();
    editable.textContent = '';
    try {
      editable.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        data: null,
        inputType: 'deleteContentBackward',
      }));
    } catch {
      editable.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await wait(700);
    return JSON.stringify({ ok: true, cleared: editable.textContent === '' });
  })()`;
}

export function markCn46SizeOptionScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    let marked = false;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const sizeGroup = [...document.querySelectorAll('.so-list.so-hidable-show li')]
        .find((element) => element.getAttribute('title') === '中国码单码'
          || normalize(element.textContent) === normalize('中国码单码'));
      const groupList = sizeGroup?.closest('ul');
      const option = [...document.querySelectorAll('.so-list.so-hidable-show label.so-select-option')]
        .find((element) => {
          if (groupList?.contains(element)) return false;
          const label = normalize(element.getAttribute('title') || element.innerText);
          return label === 'cn46' || label === 'cn46cn46';
        });
      const checkbox = option?.querySelector('label input[type="checkbox"]');
      const checkboxLabel = checkbox?.closest('label.so-checkinput-checkbox-container');
      if (checkbox && checkboxLabel) {
        marked = true;
        return JSON.stringify({ ok: true, marked: true, selected: checkbox.checked === true });
      }
      await wait(200);
    }
    return marked
      ? JSON.stringify({ ok: true, marked: true, selected: false })
      : JSON.stringify({ ok: false, reason: 'cn46-option-missing' });
  })()`;
}

export function markCn46SizePickerOutsideScript(): string {
  return `(() => {
    const row = [...document.querySelectorAll('.spmp_style__specContentRow--iGOyyx0e')]
      .find((element) => String(element.innerText || '').includes('其他规格'));
    const outside = row?.firstElementChild || row;
    if (!outside) return JSON.stringify({ ok: false, reason: 'size-picker-outside-missing' });
    outside.setAttribute('data-commerce-assistant-cn46-size-outside', 'true');
    outside.scrollIntoView({ block: 'center' });
    return JSON.stringify({ ok: true, marked: true });
  })()`;
}

export function readCn46SizeStateScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    let sizes = [];
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const groups = [...document.querySelectorAll('.spmp_style__specValues--xvosvt9D')];
      sizes = [...(groups.at(-1)?.querySelectorAll('.spmp_style__specValueItem--mHIth8aj') || [])]
        .map((element) => normalize(
          element.querySelector('.so-select-input[title]')?.getAttribute('title') || element.innerText,
        ))
        .filter(Boolean);
      if (sizes.includes('cn46')) return JSON.stringify({ ok: true, added: true, sizes });
      await wait(200);
    }
    return JSON.stringify({ ok: true, added: false, sizes });
  })()`;
}

export function markCn46SupplyBatchScript(action: string, color: string): string {
  return `(async () => {
    const action = ${JSON.stringify(action)};
    const color = ${JSON.stringify(color)};
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const marker = 'data-commerce-assistant-cn46-supply-' + action;
    document.querySelectorAll('[' + marker + ']')
      .forEach((element) => element.removeAttribute(marker));
    if (action === 'fill') {
      document.querySelectorAll('[data-commerce-assistant-cn46-supply-price],\
        [data-commerce-assistant-cn46-supply-apply]').forEach((element) => {
          element.removeAttribute('data-commerce-assistant-cn46-supply-price');
          element.removeAttribute('data-commerce-assistant-cn46-supply-apply');
        });
    }
    const root = document.querySelector('.supplier_info');
    if (!root) return JSON.stringify({ ok: false, reason: 'supplier-info-missing' });
    const selects = [...root.querySelectorAll('.so-select-inner')]
      .filter((element) => element.getBoundingClientRect().width > 0);
    const expanded = selects.length >= 2;
    if (action === 'expand') {
      if (expanded) return JSON.stringify({ ok: true, expanded: true });
      const expand = [...root.querySelectorAll('span')]
        .find((element) => String(element.innerText || '').trim() === '展开');
      if (!expand) return JSON.stringify({ ok: false, reason: 'supply-expand-missing' });
      expand.setAttribute('data-commerce-assistant-cn46-supply-expand', 'true');
      expand.scrollIntoView({ block: 'center' });
      return JSON.stringify({ ok: true, expanded: false, marked: true });
    }
    if (!expanded) return JSON.stringify({ ok: false, reason: 'supply-batch-collapsed' });
    if (action === 'all-colors') {
      const select = selects[0];
      if (!select) return JSON.stringify({ ok: false, reason: 'color-filter-missing' });
      const value = normalize(select.querySelector('.so-select-input[title]')?.getAttribute('title'));
      const visible = normalize(select.innerText);
      const selected = !value && (!visible || /^(请选择|请选择颜色|颜色|全部)$/.test(visible));
      return JSON.stringify({ ok: true, selected, observed: value || visible });
    }
    if (action === 'color' || action === 'size') {
      const select = selects[action === 'color' ? 0 : 1];
      const expected = action === 'color' ? color : 'CN46';
      const selected = normalize(select?.innerText) === normalize(expected);
      if (!select) return JSON.stringify({ ok: false, reason: action + '-filter-missing' });
      select.setAttribute('data-commerce-assistant-cn46-supply-' + action, 'true');
      select.scrollIntoView({ block: 'center' });
      return JSON.stringify({ ok: true, marked: true, selected });
    }
    if (action === 'color-option' || action === 'size-option') {
      const expected = action === 'color-option' ? color : 'CN46';
      for (let attempt = 0; attempt < 15; attempt += 1) {
        const option = [...document.querySelectorAll('.so-list .so-select-option')]
          .find((element) => (element.offsetWidth || element.offsetHeight)
            && normalize(element.getAttribute('title') || element.innerText) === normalize(expected));
        if (option) {
          option.setAttribute('data-commerce-assistant-cn46-supply-' + action, 'true');
          return JSON.stringify({ ok: true, marked: true });
        }
        await wait(100);
      }
      return JSON.stringify({ ok: false, reason: action + '-missing' });
    }
    const price = root.querySelector('input[placeholder="价格"]');
    const apply = [...root.querySelectorAll('button')]
      .find((element) => String(element.innerText || '').trim() === '批量填写' && !element.disabled);
    if (price) price.setAttribute('data-commerce-assistant-cn46-supply-price', 'true');
    if (apply) apply.setAttribute('data-commerce-assistant-cn46-supply-apply', 'true');
    return JSON.stringify({ ok: !!price && !!apply, priceMarked: !!price, applyMarked: !!apply });
  })()`;
}

export function prepareCn46BackfillScript(plan: Cn46BackfillPlan, verifyOnly = false): string {
  return `(async () => {
    const plan = ${JSON.stringify(plan)};
    const verifyOnly = ${JSON.stringify(verifyOnly)};
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const numberMatches = (value, expected) => Number(value) === Number(expected);
    const setValue = (input, value) => {
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, String(value));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    };
    const sizeState = JSON.parse(await ${readCn46SizeStateScript()});
    if (sizeState.added !== true) return JSON.stringify({ ok: false, reason: 'cn46-size-missing' });
    ${cn46VirtualTableScanner}
    const root = document.querySelector('.package_info');
    if (!root) return JSON.stringify({ ok: false, reason: 'package-table-missing' });
    const values = new Map();
    await scanRows(root, async ({ row, color, skc, size }) => {
      if (size !== 'CN46') return;
      const target = plan.colors.find((candidate) => skc && candidate.skc === skc)
        || plan.colors.find((candidate) => normalize(candidate.color) === normalize(color));
      if (!target) return;
      const inputs = [
        row.querySelector('input[placeholder*="重量"],[data-field-path*="weight"] input'),
        row.querySelector('input[placeholder^="长"],input[placeholder*="最长边"]'),
        row.querySelector('input[placeholder^="宽"],input[placeholder*="次长边"]'),
        row.querySelector('input[placeholder^="高"],input[placeholder*="最短边"]'),
      ];
      const expected = [target.package.weightGrams, target.package.dimensionsCm.length,
        target.package.dimensionsCm.width, target.package.dimensionsCm.height];
      if (!verifyOnly) expected.forEach((value, index) => setValue(inputs[index], value));
      const unit = row.querySelector('[data-field-path*="sizeUnit"] .so-select-inner');
      if (unit && normalize(unit.innerText) !== 'cm') {
        unit.click();
        await wait(100);
        const dataId = unit.getAttribute('data-id');
        const list = [...document.querySelectorAll('.so-list.so-hidable-show')]
          .find((candidate) => candidate.getAttribute('data-id') === dataId);
        [...(list?.querySelectorAll('.so-select-option') || [])]
          .find((option) => normalize(option.innerText) === 'cm')?.click();
        await wait(100);
      }
      values.set(normalize(target.color), {
        package: inputs.map((input) => input?.value),
        unit: normalize(unit?.innerText),
      });
    });
    const missing = [];
    for (const target of plan.colors) {
      const observed = values.get(normalize(target.color));
      const expected = [target.package.weightGrams, target.package.dimensionsCm.length,
        target.package.dimensionsCm.width, target.package.dimensionsCm.height];
      if (!observed) { missing.push(target.color + ':cn46-row'); continue; }
      observed.package.forEach((value, index) => {
        if (!numberMatches(value, expected[index])) missing.push(target.color + ':package:' + index);
      });
      if (observed.unit !== 'cm') missing.push(target.color + ':unit');
    }
    return JSON.stringify({ ok: missing.length === 0, missing: [...new Set(missing)] });
  })()`;
}

export function fillCn46DraftStockScript(plan: Cn46BackfillPlan): string {
  return `(async () => {
    const plan = ${JSON.stringify(plan)};
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const root = document.querySelector('.supplier_info');
    if (!root) return JSON.stringify({ ok: false, reason: 'supplier-table-missing' });
    ${cn46VirtualTableScanner}
    let edit = null;
    await scanRows(root, async ({ row, color, skc, size }) => {
      const target = plan.colors.find((candidate) => skc && candidate.skc === skc)
        || plan.colors.find((candidate) => normalize(candidate.color) === normalize(color));
      if (target && size === 'CN46') {
        edit = [...row.querySelectorAll('button,a,span')]
          .find((element) => String(element.textContent || '').includes('编辑库存')) || null;
        if (edit) return false;
      }
    });
    if (!edit) return JSON.stringify({ ok: false, reason: 'stock-button-missing' });
    edit.click();
    let modal = null;
    for (let attempt = 0; attempt < 15 && !modal; attempt += 1) {
      await wait(200);
      modal = [...document.querySelectorAll('.so-modal-panel')]
        .find((element) => element.offsetWidth || element.offsetHeight) || null;
    }
    if (!modal) return JSON.stringify({ ok: false, reason: 'stock-modal-missing' });
    const values = new Map();
    await scanRows(modal, async ({ row, color, skc, size }) => {
      if (size !== 'CN46') return;
      const target = plan.colors.find((candidate) => skc && candidate.skc === skc)
        || plan.colors.find((candidate) => normalize(candidate.color) === normalize(color));
      if (!target || !normalize(row.innerText).includes(normalize(target.warehouse.name))) return;
      const input = row.querySelector('input[type="text"]');
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, String(target.warehouse.inventory));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      values.set(normalize(target.color), input.value);
    });
    const missing = [];
    for (const target of plan.colors) {
      if (Number(values.get(normalize(target.color))) !== target.warehouse.inventory) {
        missing.push(target.color + ':inventory');
      }
    }
    if (missing.length) return JSON.stringify({ ok: false, missing: [...new Set(missing)] });
    const confirm = [...modal.querySelectorAll('button')]
      .find((button) => String(button.textContent || '').trim() === '确定' && !button.disabled);
    if (!confirm) return JSON.stringify({ ok: false, missing: ['stock-confirm'] });
    confirm.click();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await wait(100);
      if (!(modal.offsetWidth || modal.offsetHeight)) {
        return JSON.stringify({ ok: true, missing: [] });
      }
    }
    return JSON.stringify({ ok: false, missing: ['stock-modal-still-open'] });
  })()`;
}

export function updateCn46InventoryScript(plan: Cn46BackfillPlan): string {
  return `(async () => {
    const plan = ${JSON.stringify(plan)};
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const post = async (path, body) => {
      const response = await fetch('/spmp-api-prefix' + path, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(path + ':' + response.status);
      return response.json();
    };
    try {
      const [inventory, warehouses] = await Promise.all([
        post('/spmp/product/inventory/query', { spu_name: plan.spu }),
        post('/spmp/inventory/query_merchant_warehouse', {}),
      ]);
      if (String(inventory?.code) !== '0') return JSON.stringify({ ok: false, reason: 'inventory-query-failed' });
      const warehouseList = String(warehouses?.code) === '0' && Array.isArray(warehouses?.info?.data)
        ? warehouses.info.data : [];
      const skcs = Array.isArray(inventory?.info?.skc_info) ? inventory.info.skc_info : [];
      const changes = [];
      const missing = [];
      for (const target of plan.colors) {
        const skc = skcs.find((candidate) => String(candidate?.skc_name) === target.skc);
        const sku = (Array.isArray(skc?.sku_info) ? skc.sku_info : []).find((candidate) =>
          (Array.isArray(candidate?.sale_name_info) ? candidate.sale_name_info : [])
            .some((sale) => normalize(sale?.sale_name) === 'cn46'));
        const current = (Array.isArray(sku?.inventory_info) ? sku.inventory_info : [])
          .find((candidate) => normalize(candidate?.merchant_warehouse_name || candidate?.supplier_warehouse_name)
            === normalize(target.warehouse.name));
        const warehouse = current || warehouseList.find((candidate) =>
          normalize(candidate?.warehouse_name) === normalize(target.warehouse.name));
        const warehouseCode = current?.merchant_warehouse_code || warehouse?.warehouse_code;
        if (!skc?.skc_name || !sku?.sku_code || !warehouseCode) {
          missing.push(target.color);
          continue;
        }
        changes.push({
          skc_code: skc.skc_code,
          skc_name: skc.skc_name,
          sku_info: [{
            sku_code: sku.sku_code,
            delivery_mode: sku.delivery_mode,
            warehouse_info_list: [{
              merchant_warehouse_code: warehouseCode,
              before_change_inventory_num: Number(current?.inventory_quantity ?? current?.inventory_num ?? 0),
              after_change_inventory_num: 1,
            }],
          }],
        });
      }
      if (missing.length || changes.length !== plan.colors.length) {
        return JSON.stringify({ ok: false, reason: 'cn46-inventory-target-missing', missing });
      }
      const updated = await post('/spmp/product/inventory/update', { skc_info: changes });
      const errors = Array.isArray(updated?.info?.data) ? updated.info.data : [];
      return JSON.stringify({
        ok: String(updated?.code) === '0' && errors.length === 0,
        reason: String(updated?.code) === '0' && errors.length === 0 ? undefined : 'inventory-update-failed',
      });
    } catch (error) {
      return JSON.stringify({ ok: false, reason: 'inventory-request-failed', detail: String(error?.message || error) });
    }
  })()`;
}

export function verifyCn46BackfillScript(plan: Cn46BackfillPlan): string {
  return `(async () => {
    const plan = ${JSON.stringify(plan)};
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const post = async (path, body) => {
      const response = await fetch('/spmp-api-prefix' + path, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(path + ':' + response.status);
      return response.json();
    };
    try {
      const [detailResponse, inventoryResponse] = await Promise.all([
        post('/spmp/product/get_product_detail', { embryo: false, spu_name: plan.spu }),
        post('/spmp/product/inventory/query', { spu_name: plan.spu }),
      ]);
      if (String(detailResponse?.code) !== '0' || String(inventoryResponse?.code) !== '0') {
        return JSON.stringify({ ok: false, reason: 'cn46-verification-query-failed' });
      }
      const detail = detailResponse?.info;
      const detailSkcs = Array.isArray(detail?.skc_list) ? detail.skc_list : [];
      const inventorySkcs = Array.isArray(inventoryResponse?.info?.skc_info) ? inventoryResponse.info.skc_info : [];
      const mismatches = [];
      const observed = [];
      let cn46Ready = true;
      let stockReady = true;
      for (const target of plan.colors) {
        const inventorySkc = inventorySkcs.find((candidate) => String(candidate?.skc_name) === target.skc);
        const inventorySku = (Array.isArray(inventorySkc?.sku_info) ? inventorySkc.sku_info : [])
          .find((candidate) => (Array.isArray(candidate?.sale_name_info) ? candidate.sale_name_info : [])
            .some((sale) => normalize(sale?.sale_name) === 'cn46'));
        const detailSkc = detailSkcs.find((candidate) => String(candidate?.skc_name) === target.skc);
        const sku = (Array.isArray(detailSkc?.sku_list) ? detailSkc.sku_list : [])
          .find((candidate) => String(candidate?.sku_code) === String(inventorySku?.sku_code));
        const warehouse = (Array.isArray(inventorySku?.inventory_info) ? inventorySku.inventory_info : [])
          .find((candidate) => normalize(candidate?.merchant_warehouse_name || candidate?.supplier_warehouse_name)
            === normalize(target.warehouse.name));
        const price = sku?.cost_info?.cost_price;
        const packageValues = [sku?.weight, sku?.length, sku?.width, sku?.height, sku?.length_unit];
        const inventory = warehouse?.inventory_quantity ?? warehouse?.inventory_num;
        if (!inventorySku?.sku_code || !sku) {
          cn46Ready = false;
          mismatches.push(target.color + ':cn46-sku');
        } else {
          if (Number(price) !== Number(target.price)) mismatches.push(target.color + ':price');
          const expected = [target.package.weightGrams, target.package.dimensionsCm.length,
            target.package.dimensionsCm.width, target.package.dimensionsCm.height];
          packageValues.slice(0, 4).forEach((value, index) => {
            if (Number(value) !== Number(expected[index])) mismatches.push(target.color + ':package:' + index);
          });
          if (normalize(packageValues[4]) !== 'cm') mismatches.push(target.color + ':unit');
        }
        if (Number(inventory) !== 1) {
          stockReady = false;
          mismatches.push(target.color + ':stock');
        }
        observed.push({
          color: target.color,
          skc: target.skc,
          price: price === undefined ? undefined : String(price),
          package: packageValues,
          warehouse: { name: target.warehouse.name, inventory },
        });
      }
      const productStatus = detail?.on_way_document ? 'reviewing'
        : detail?.is_publish === false ? 'offline' : 'online';
      if (productStatus === 'offline') mismatches.push('product-status');
      return JSON.stringify({
        ok: mismatches.length === 0,
        cn46Ready,
        stockReady,
        mismatches: [...new Set(mismatches)],
        productStatus,
        observed,
      });
    } catch (error) {
      return JSON.stringify({ ok: false, reason: 'cn46-verification-request-failed', detail: String(error?.message || error) });
    }
  })()`;
}

export function markCn46SubmitScript(): string {
  return `(() => {
    document.querySelectorAll('[data-commerce-assistant-cn46-submit]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-cn46-submit'));
    const button = document.querySelector('button[data-apmclick="商品发布页面-发布助手-发布商品"]')
      || [...document.querySelectorAll('button')].find((element) => (element.textContent || '').trim() === '发布商品');
    if (!button || button.disabled) return JSON.stringify({ ready: false });
    button.setAttribute('data-commerce-assistant-cn46-submit', 'true');
    return JSON.stringify({ ready: true });
  })()`;
}

export function maintenanceFailure(
  result: Record<string, unknown> | undefined,
  fallback: string,
): MaintenanceSubmissionResult {
  const reason = stringValue(result?.reason) ?? (Array.isArray(result?.mismatches)
    ? (result.mismatches as unknown[]).map(String).join(", ")
    : fallback);
  return { state: "failed", reason };
}

export function cn46Verification(
  result: Record<string, unknown> | undefined,
): NonNullable<MaintenanceSubmissionResult["verification"]> | undefined {
  if (!result || !["online", "reviewing", "offline"].includes(String(result.productStatus)) ||
    !Array.isArray(result.observed)) return undefined;
  return {
    productStatus: result.productStatus as "online" | "reviewing" | "offline",
    colors: result.observed.map((value) => {
      const color = record(value);
      const warehouse = record(color.warehouse);
      return {
        color: String(color.color ?? ""),
        ...(typeof color.skc === "string" ? { skc: color.skc } : {}),
        ...(typeof color.price === "string" ? { price: color.price } : {}),
        ...(Array.isArray(color.package) ? { package: color.package as Array<string | number | undefined> } : {}),
        ...(typeof warehouse.name === "string" ? {
          warehouse: {
            name: warehouse.name,
            ...(typeof warehouse.inventory === "string" || typeof warehouse.inventory === "number"
              ? { inventory: warehouse.inventory }
              : {}),
          },
        } : {}),
      };
    }),
  };
}

export function readMaintenanceSubmission(value: unknown): MaintenanceSubmissionResult {
  const page = readJsonResult(value);
  const bodyText = stringValue(page?.bodyText) ?? "";
  if (/提交成功[，,]?等待审核|审核中|待审核|处理中/.test(bodyText)) {
    return { state: "reviewing", reason: "提交成功，等待审核中" };
  }
  if (/已上架|销售中|修改成功|变更成功/.test(bodyText)) {
    return { state: "succeeded", reason: "平台确认修改成功。" };
  }
  if (/提交失败|校验失败|发布失败|已拒绝/.test(bodyText)) {
    return { state: "failed", reason: bodyText.slice(0, 300) };
  }
  return { state: "result_unknown", reason: "SHEIN did not expose a verifiable CN46 submission result." };
}
