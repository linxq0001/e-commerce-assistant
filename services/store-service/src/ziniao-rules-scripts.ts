/**
 * 「发布页分类面板 → 末级类目 → 编辑器」的共用脚本片段。
 * 读规则和填表都要先站在这张编辑页上，所以两处共用同一条实测可用的路径。
 * 单次 page exec 有约 30 秒上限，所有等待都收敛到脚本预算内。
 */
export function publishingPagePrelude(): string {
  return `
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const visible = (element) => !!element && !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
    const byText = (value, root = document) => [...root.querySelectorAll('a,button,span,div')]
      .find((node) => visible(node) && node.textContent?.trim() === value);
    // ZClaw Bridge 对单次 page exec 有约 30 秒上限，超时只会得到误导性的连接错误。
    // 所有等待都收敛到脚本预算内，到点就返回 retryAfterRefresh，交给调用方刷新后重跑。
    const scriptDeadline = Date.now() + 20000;
    const waitFor = async (predicate, timeout = 30000) => {
      const deadline = Math.min(Date.now() + timeout, scriptDeadline);
      let value;
      while (!(value = predicate()) && Date.now() < deadline) await wait(250);
      return value;
    };
    const pickerNode = () => document.querySelector('[class*="panel_child_item_"]');
    const attributeForm = () => document.querySelector('[data-field-path^="attr:"]');
    const selectedLabels = () => {
      const matched = /已选分类\\s*([^\\n]+?)\\s*修改分类/.exec(document.body?.innerText || '');
      return matched ? matched[1].trim() : null;
    };
    // 面板没渲染时不在页面内跳转：由调用方用 page visit 重新导航，
    // 这样离开未保存表单时的浏览器确认框会被 CLI 自动接受。
    const pickerReady = () => !!pickerNode();

    const idOf = (item) => item?.category_id ?? item?.categoryId ?? item?.id;
    const nameOf = (item) => item?.category_name ?? item?.categoryName ?? item?.name ?? item?.label;
    const childrenOf = (item) => {
      for (const key of ['children', 'childList', 'child_list', 'childCategoryList', 'subCategories']) {
        if (Array.isArray(item?.[key]) && item[key].length) return item[key];
      }
      return [];
    };
    const findCategoryPath = (items, parentIds, parentLabels) => {
      if (!Array.isArray(items)) return null;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const rawId = idOf(item);
        if (rawId == null) continue;
        const ids = parentIds.concat(String(rawId));
        const labels = parentLabels.concat(String(nameOf(item) ?? '').trim());
        if (String(rawId) === categoryId) return { ids: ids, labels: labels };
        const found = findCategoryPath(childrenOf(item), ids, labels);
        if (found) return found;
      }
      return null;
    };
    let target = null;
    const scanTarget = () => {
      if (target) return target;
      let scanned = 0;
      const visited = new WeakSet();
      const inspect = (value, depth) => {
        if (target || !value || typeof value !== 'object' || depth > 9 ||
          scanned > 150000 || visited.has(value)) return;
        visited.add(value);
        scanned += 1;
        if (Array.isArray(value)) {
          target = findCategoryPath(value, [], []);
          if (target) return;
          for (const child of value) inspect(child, depth + 1);
          return;
        }
        if (value.keygen === 'category_id' && Array.isArray(value.data)) {
          target = findCategoryPath(value.data, [], []);
          if (target) return;
        }
        for (const key of Object.keys(value)) {
          if (['_owner', 'return', 'child', 'sibling', 'stateNode', 'ref', 'alternate'].includes(key)) continue;
          inspect(value[key], depth + 1);
        }
      };
      const panelRoots = [...document.querySelectorAll(
        '[class*="panelWrapper"],[class*="panel_"],[class*="itemContent"],[class*="category"]',
      )].slice(0, 60);
      for (const element of panelRoots) {
        if (target) break;
        for (const key of Object.keys(element)) {
          if (!key.startsWith('__reactFiber$') && !key.startsWith('__reactProps$')) continue;
          let fiber = element[key];
          for (let depth = 0; fiber && depth < 20 && !target; depth += 1, fiber = fiber.return) {
            inspect(fiber.memoizedProps, 0);
            inspect(fiber.memoizedState, 0);
          }
        }
      }
      target ||= document.querySelector('[class~="panel_child_item_' + CSS.escape(categoryId) + '"]')
        ? { ids: [categoryId], labels: [] } : null;
      return target;
    };
    scanTarget();

    // 逐级点开分类面板；某一级没有渲染出来就返回 false，交给调用方刷新重试。
    const clickCategoryPath = async (path) => {
      for (const id of path) {
        const node = await waitFor(() => document.querySelector(
          '[class~="panel_child_item_' + CSS.escape(id) + '"]',
        ), 6000);
        if (!node) return false;
        node.click();
        await wait(400);
      }
      return path.length > 0;
    };
    const selectionMatches = () => {
      const shown = selectedLabels();
      if (!shown || !target || !target.labels.length) return false;
      const shownLabels = shown.split('>').map((label) => label.trim()).filter(Boolean);
      return shownLabels.length === target.labels.length
        && shownLabels.every((label, index) =>
          !!label && !!target.labels[index] && label.includes(target.labels[index]));
    };

    // 分步向导的第一屏是分类面板：选到末级类目并点「确认，下一步」之后才是编辑页。
    const enterEditor = async () => {
      if (!await waitFor(pickerReady, 30000)) return { ok: false, reason: 'category-picker-missing' };
      target = null;
      scanTarget();
      let clicked = target ? await clickCategoryPath(target.ids) : false;
      if (!clicked) {
        // 子类没有渲染出来时，先点别的类目再点回来，强制刷新选中的分类子项。
        // 之前选过的末级类目会让一级类目保持选中态，再点它不会展开子类，所以要避开它。
        const activeId = target?.ids?.[0];
        const other = [...document.querySelectorAll('[class*="panel_child_item_"]')]
          .find((element) => visible(element)
            && (!activeId || !element.classList.contains('panel_child_item_' + activeId)));
        if (other) {
          other.click();
          await wait(600);
          clicked = target ? await clickCategoryPath(target.ids) : false;
        }
      }
      if (!clicked) return { ok: false, reason: 'category-not-selected' };
      const next = await waitFor(() => byText('确认，下一步'), 8000);
      next?.click();
      if (next) {
        await waitFor(() => location.href.includes('/spmp/commoditiesInfo') && attributeForm());
      }
      return { ok: true };
    };
  `;
}

/** 只做导航：把店铺窗口带到目标末级类目的编辑页，并回报沿途的失败点。 */
export function enterCategoryEditorScript(categoryId: string): string {
  return `(async () => {
    const categoryId = ${JSON.stringify(categoryId)};
    ${publishingPagePrelude()}
    // 卖家中心登录态还在、但 sellerhub 的 SSO 会话过期时，直接访问发布页会停在登录页。
    // 这时候等分类面板没有意义，直接把"需要重新登录"报回给调用方。
    if (/账号登录|扫码登录|忘记密码/.test(document.body?.innerText || '')) {
      return JSON.stringify({ ok: false, reason: 'store-login-required', url: location.href });
    }
    const entered = await enterEditor();
    return JSON.stringify({
      ...entered,
      url: location.href,
      hasAttributeForm: !!attributeForm(),
      hasSpecInfo: !!document.querySelector('#spec_info'),
    });
  })()`;
}

export function readRulesScript(categoryId: string, navigateToPublishing = true): string {
  return `(async () => {
    const categoryId = ${JSON.stringify(categoryId)};
    const navigateToPublishing = ${JSON.stringify(navigateToPublishing)};
    ${publishingPagePrelude()}

    if (navigateToPublishing || !(selectionMatches() && attributeForm())) {
      const entered = await enterEditor();
      // 分类面板始终没渲染或选不中：交给调用方刷新页面后再跑一次脚本。
      if (!entered.ok) {
        return JSON.stringify({ ok: false, retryAfterRefresh: true, categories: [], fields: [] });
      }
    }
    const pageText = document.body?.innerText || '';

    // The project deliberately uses SHEIN's single-input legacy English title.
    const switchToLegacy = byText('切回旧版标题');
    if (switchToLegacy) {
      switchToLegacy.click();
      await wait(150);
      const dialog = [...document.querySelectorAll('[role="dialog"],[class*="dialog"],[class*="modal"]')]
        .find(visible);
      (byText('确定', dialog || document) || byText('确认', dialog || document))?.click();
      await wait(500);
    }
    const titleArea = document.querySelector('.main_name') || document;
    const titleInput = [...titleArea.querySelectorAll('input')]
      .find((element) => /150/.test(element.getAttribute('placeholder') || '') || element.maxLength === 150);
    const title = {
      mode: byText('切换新版标题', titleArea) && titleInput ? 'legacy' : 'structured',
      language: 'en',
      ...(titleInput ? { maxLength: titleInput.maxLength > 0 ? titleInput.maxLength : 150 } : {}),
    };

    const selectedPath = /已选分类\\s*([^\\n]+(?:>[^\\n]+)+)\\s*修改分类/.exec(pageText)?.[1]?.trim();
    const categoryNodes = [...document.querySelectorAll('[data-category-id]')];
    const categories = categoryNodes.map((node) => ({
      id: node.getAttribute('data-category-id'),
      label: (node.textContent || '').trim(),
    })).filter((item) => item.id && item.label);
    if (!categories.some((item) => item.id === categoryId) && selectedPath) {
      const labels = selectedPath.split('>').map((label) => label.trim()).filter(Boolean);
      categories.push({
        id: categoryId,
        label: selectedPath,
        path: labels.map((label, index) => ({
          ...(index === labels.length - 1 ? { id: categoryId } : {}),
          label,
        })),
      });
    }

    const businessRecords = (scope, maximumFiberDepth = 12) => {
      const records = [];
      const visited = new WeakSet();
      const inspect = (value, depth) => {
        if (!value || typeof value !== 'object' || visited.has(value) || depth > 6) return;
        visited.add(value);
        if (Array.isArray(value)) {
          for (const child of value) inspect(child, depth + 1);
          return;
        }
        if ((value.attribute_id != null && value.attribute_name) ||
          (value.attribute_value_id != null && value.attribute_value)) records.push(value);
        for (const key of Object.keys(value)) {
          if (key === '_owner' || key === 'return' || key === 'child' || key === 'sibling' || key === 'stateNode') continue;
          const child = value[key];
          if (child && typeof child === 'object' &&
            (depth < 2 || /^(data|value|Vvalue|props|children|memoizedProps|memoizedState|attribute_)/.test(key))) {
            inspect(child, depth + 1);
          }
        }
      };
      for (const element of [scope, ...scope.querySelectorAll('*')]) {
        for (const key of Object.keys(element)) {
          if (!key.startsWith('__reactFiber$') && !key.startsWith('__reactProps$')) continue;
          let fiber = element[key];
          for (let depth = 0; fiber && depth < maximumFiberDepth; depth += 1, fiber = fiber.return) {
            inspect(fiber.memoizedProps || fiber, 0);
            inspect(fiber.memoizedState, 0);
          }
        }
      }
      return records;
    };
    const optionsFrom = (scopes, maximumFiberDepth = 12) => {
      const records = scopes.flatMap((scope) => businessRecords(scope, maximumFiberDepth));
      const groups = new Map(records.flatMap((item) => item.group_id != null &&
        Array.isArray(item.attribute_value_info_list)
        ? [[String(item.group_id), String(item.group_name || item.group_default_name || '')]] : []));
      const options = new Map();
      for (const item of records) {
        if (item.attribute_value_id == null || !item.attribute_value ||
          (item.group_id != null && Array.isArray(item.attribute_value_info_list))) continue;
        const id = String(item.attribute_value_id);
        if (options.has(id)) continue;
        const candidateGroupId = item.parent_group_id != null ? String(item.parent_group_id) : undefined;
        const groupId = candidateGroupId && groups.has(candidateGroupId) ? candidateGroupId : undefined;
        options.set(id, {
          id,
          label: String(item.attribute_value),
          ...(item.attribute_value_en ? { labelEn: String(item.attribute_value_en) } : {}),
          ...(groupId ? { groupId, ...(groups.get(groupId) ? { groupLabel: groups.get(groupId) } : {}) } : {}),
        });
      }
      return [...options.values()];
    };

    const attributeContent = document.querySelector('[class*="productAttributeContent"]');
    let requirement = 'optional';
    const fields = [];
    for (const child of attributeContent ? [...attributeContent.children] : []) {
      const groupText = (child.innerText || '').trim();
      if (child.matches('[class*="attrGroupTitle"]')) {
        if (/必填|required/i.test(groupText)) requirement = 'required';
        else if (/重要|important/i.test(groupText)) requirement = 'recommended';
        continue;
      }
      if (!child.matches('[data-attr-type="product"]')) continue;
      const item = child.querySelector('[class*="productAttrItem"]');
      if (!item) continue;
      if (item.classList.contains('collapsedControlAttr')) requirement = 'optional';
      const fieldPath = child.querySelector('[data-field-path^="attr:"]')?.getAttribute('data-field-path');
      const id = /^attr:(.+)$/.exec(fieldPath || '')?.[1];
      const labelNode = [...child.querySelectorAll('span')]
        .find((node) => /productAttrLabel--/.test(node.className));
      const labelEn = child.querySelector('[class*="attrValRenderItemEnText"]')?.textContent?.trim();
      const labelClone = labelNode?.cloneNode(true);
      labelClone?.querySelector?.('[class*="attrValRenderItemEnText"]')?.remove();
      const directLabel = [...(labelNode?.childNodes || [])]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent?.trim()).filter(Boolean).join(' ');
      const label = directLabel || labelClone?.textContent?.trim();
      if (!id || !label) continue;
      // Product option data is attached to the field's own select. Walking farther
      // reaches the shared form and would mix options from unrelated attributes.
      const options = optionsFrom([child], 3);
      const input = child.querySelector('input,textarea,select');
      const control = options.length || child.querySelector('.merchant-ui-select,.so-select,select') ? 'select'
          : input?.tagName === 'TEXTAREA' ? 'textarea'
            : input?.type === 'number' ? 'number' : 'text';
      const constraints = {
        ...(input?.minLength >= 0 ? { minLength: input.minLength } : {}),
        ...(input?.maxLength >= 0 ? { maxLength: input.maxLength } : {}),
      };
      fields.push({
        id,
        label,
        ...(labelEn ? { labelEn } : {}),
        control,
        required: requirement === 'required' || item.classList.contains('soui-form-item-wrapper-required'),
        requirement: item.classList.contains('soui-form-item-wrapper-required') ? 'required' : requirement,
        ...(options.length ? {
          options: options.map((option) => option.id),
          optionLabels: Object.fromEntries(options.map((option) => [option.id,
            option.labelEn ? option.label + ' / ' + option.labelEn : option.label])),
        } : {}),
        ...(Object.keys(constraints).length ? { constraints } : {}),
      });
    }

    const ensureSizeAxis = async () => {
      if ([...document.querySelectorAll('#spec_info .other_spec_name')]
        .some((node) => /尺寸|size/i.test(node.innerText || ''))) return;
      const add = byText('添加规格类型', document.querySelector('#spec_info') || document);
      if (!add) return;
      add.click();
      await wait(300);
      const other = [...document.querySelectorAll('#spec_info .other_spec_name')].at(-1);
      const select = other?.querySelector('.so-select-inner');
      if (!select) return;
      select.click();
      await wait(150);
      const option = [...document.querySelectorAll('li,[class*="select-option"],[class*="select_item"],div')]
        .filter(visible)
        .find((node) => /^(尺寸|尺寸\\s*Size|Size)$/.test((node.textContent || '').trim()));
      option?.click();
      if (option) await wait(300);
    };
    await ensureSizeAxis();

    const selectNodes = [...document.querySelectorAll('#spec_info .so-select')];
    const axisNodes = selectNodes.filter((node) => /specAttrSelect/.test(node.className));
    const variantAxes = axisNodes.flatMap((axisNode) => {
      const start = selectNodes.indexOf(axisNode);
      const end = selectNodes.findIndex((node, index) => index > start && /specAttrSelect/.test(node.className));
      const valueScopes = selectNodes.slice(start + 1, end < 0 ? selectNodes.length : end);
      const axisRecords = businessRecords(axisNode).filter((item) => item.attribute_id != null && item.attribute_name);
      const shown = (axisNode.innerText || '').trim();
      const selected = axisRecords.find((item) => shown.includes(String(item.attribute_name))) || axisRecords[0];
      if (!selected) return [];
      const role = axisNode.closest('.main_spec_name') ? 'main' : 'other';
      return [{
        id: String(selected.attribute_id),
        label: String(selected.attribute_name),
        ...(selected.attribute_name_en ? { labelEn: String(selected.attribute_name_en) } : {}),
        role,
        requirement: /重要|important/i.test(shown) ? 'recommended' : 'optional',
        supportsImages: role === 'main',
        options: optionsFrom(valueScopes),
      }];
    });
    const dimensions = /(\\d{3,5})\\s*[x×*]\\s*(\\d{3,5})\\s*(?:px|像素)?/i.exec(pageText);
    const maximumCount = /(?:最多|不超过|max(?:imum)?)\\s*(\\d{1,2})\\s*(?:张|幅|个|images?)/i.exec(pageText)?.[1];
    const media = { ...(dimensions ? { minimumWidth: Number(dimensions[1]), minimumHeight: Number(dimensions[2]) } : {}), ...(maximumCount ? { maximumCount: Number(maximumCount) } : {}) };
    const variantAxisLimit = /最多添加\\s*(\\d+)\\s*个销售属性/.exec(pageText)?.[1];
    return JSON.stringify({
      ok: fields.length > 0 && categories.length > 0,
      title,
      categories,
      fields,
      variantAxes,
      ...(variantAxisLimit ? { variantAxisLimit: Number(variantAxisLimit) } : {}),
      ...(Object.keys(media).length ? { media } : {}),
    });
  })()`;
}

/**
 * 类目属性字段方案直接来自发布页自己的模板接口：
 * POST /spmp-api-prefix/spmp/basic/query_attribute_templates { category_id }
 * 一次请求就能拿到全部属性、选项和必填状态，不需要逐级点分类面板。
 * 必填判定：attribute_status=3；有填写说明的记为重要，其余为普通。
 */
export function readAttributeTemplatesScript(categoryId: string, categoryLabel: string): string {
  return `(async () => {
    const categoryId = ${JSON.stringify(categoryId)};
    const numericId = Number(categoryId);
    const response = await fetch('/spmp-api-prefix/spmp/basic/query_attribute_templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        category_id: Number.isFinite(numericId) ? numericId : categoryId,
        spu_name: null,
      }),
    });
    let payload = null;
    try { payload = await response.json(); } catch (error) { void error; }
    if (!response.ok || !payload || String(payload.code) !== '0') {
      return JSON.stringify({
        ok: false,
        httpStatus: response.status,
        code: payload ? String(payload.code) : 'invalid-response',
        categories: [],
        fields: [],
      });
    }
    const group = (payload.info && payload.info.data ? payload.info.data[0] : null) || {};
    const infos = Array.isArray(group.attribute_infos) ? group.attribute_infos : [];
    const fields = [];
    const variantAxes = [];
    for (const info of infos) {
      const id = info && info.attribute_id != null ? String(info.attribute_id) : '';
      const label = info && info.attribute_name ? String(info.attribute_name).trim() : '';
      if (!id || !label) continue;
      const labelEn = info.attribute_name_en ? String(info.attribute_name_en).trim() : '';
      const values = Array.isArray(info.attribute_value_info_list) ? info.attribute_value_info_list : [];
      const options = values.flatMap((value) => {
        if (!value || value.attribute_value_id == null || !value.attribute_value) return [];
        const groups = Array.isArray(value.attribute_value_group_list) ? value.attribute_value_group_list : [];
        const group0 = groups[0];
        return [{
          id: String(value.attribute_value_id),
          label: String(value.attribute_value),
          ...(value.attribute_value_en ? { labelEn: String(value.attribute_value_en) } : {}),
          ...(group0 && group0.id != null
            ? { groupId: String(group0.id), groupLabel: String(group0.name || group0.multi_name || '') }
            : {}),
        }];
      });
      const requirement = Number(info.attribute_status) === 3
        ? 'required'
        : (info.attribute_doc ? 'recommended' : 'optional');
      // attribute_mode=2 / attribute_type=1 就是颜色、尺寸这类销售属性。
      if (Number(info.attribute_mode) === 2 || Number(info.attribute_type) === 1) {
        variantAxes.push({
          id, label,
          ...(labelEn ? { labelEn } : {}),
          requirement,
          options,
        });
        continue;
      }
      const hasOptions = options.length > 0;
      fields.push({
        id, label,
        ...(labelEn ? { labelEn } : {}),
        control: hasOptions ? 'select' : (Number(info.attribute_type) === 2 ? 'number' : 'text'),
        required: requirement === 'required',
        requirement,
        ...(hasOptions ? {
          options: options.map((option) => option.id),
          optionLabels: Object.fromEntries(options.map((option) =>
            [option.id, option.labelEn && option.labelEn !== option.label
              ? option.label + ' / ' + option.labelEn
              : option.label])),
        } : {}),
      });
    }
    return JSON.stringify({
      ok: fields.length > 0,
      title: { mode: 'structured', language: 'en' },
      categories: [{
        id: categoryId,
        label: ${JSON.stringify(categoryLabel)},
        path: [{ id: categoryId, label: ${JSON.stringify(categoryLabel)} }],
      }],
      fields,
      // 颜色是主销售属性（决定图片归属），排在最前面；尺寸等作为其他属性。
      variantAxes: variantAxes.slice().sort((left, right) => {
        const rank = (axis) => /颜色|color/i.test(axis.label) ? 0 : 1;
        return rank(left) - rank(right);
      }).map((axis, index) => ({
        ...axis,
        role: index === 0 ? 'main' : 'other',
        supportsImages: index === 0,
      })),
    });
  })()`;
}
