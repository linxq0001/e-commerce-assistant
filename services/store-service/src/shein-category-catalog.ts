export const SHEIN_CATEGORY_CATALOG_PARSER_VERSION = "shein-category-catalog-3";

/** SHEIN 卖家后台地址；后台可从 sso.geiwohuo.com 或 sellerhub.shein.com 进入。 */
export const sheinSellerOrigins = ["sellerhub.shein.com", "sso.geiwohuo.com", "www.geiwohuo.com"];

/** 发布商品（手动选择分类）页面路由。 */
export const sheinPublishingHash = "#/spmc/commodities-category/followsales-pro/list?externalSystem=spmp";

/**
 * 把店铺窗口导航到 SHEIN 发布商品页。
 * 紫鸟的 `store open --url` 对已经打开的窗口不会导航，只能显式改地址。
 */
export function sheinPublishingNavigationScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const path = ${JSON.stringify(sheinPublishingHash)};
    const hosts = ${JSON.stringify(sheinSellerOrigins)};
    const onSellerHub = hosts.some((host) => location.host.endsWith(host));
    if (!onSellerHub) {
      location.href = 'https://' + hosts[0] + '/' + path;
      await wait(8000);
    } else if (!location.hash.includes('commodities-category')) {
      location.hash = path;
      await wait(8000);
    }
    return JSON.stringify({ url: location.href });
  })()`;
}

/**
 * 一次性读取 SHEIN 发布页的完整类目树。
 *
 * 发布页把整棵类目树放在组件数据里（category_id / category_name / last_category / children），
 * 优先直接取这份数据；取不到时再退回逐级展开 DOM。两条路径结果按类目 ID 合并。
 * 脚本内部只使用字符串拼接，避免模板字符串转义问题。
 */
export function sheinCategoryCatalogScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const visible = (element) => !!element && !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
    const byText = (value, root = document) => [...root.querySelectorAll('a,button,span,div')]
      .find((node) => visible(node) && node.textContent?.trim() === value);

    // 发布页默认已经展开手动选择分类；只有面板还没出现时才点一次。
    if (!document.querySelector('[class*="itemContent"]')) {
      byText('手动选择分类')?.click();
      await wait(2500);
    }

    const collected = new Map();
    const remember = (entry) => {
      const previous = collected.get(entry.id);
      if (!previous) {
        collected.set(entry.id, entry);
        return;
      }
      const previousPath = previous.path || [];
      const nextPath = entry.path || [];
      collected.set(entry.id, {
        id: entry.id,
        label: previous.label || entry.label,
        path: previousPath.length >= nextPath.length ? previousPath : nextPath,
        // 任意一次看到子节点就不再当作末级类目。
        leaf: previous.leaf === false || entry.leaf === false ? false : true
      });
    };

    // 1) 页面组件数据里的整棵类目树：节点带 category_id 与 category_name。
    const nameOf = (item) => item.category_name ?? item.categoryName ?? item.name ?? item.label;
    const idOf = (item) => item.category_id ?? item.categoryId ?? item.id;
    const childArrayOf = (item) => {
      for (const key of ['children', 'childList', 'child_list', 'childCategoryList', 'subCategories']) {
        const value = item[key];
        if (Array.isArray(value) && value.length) return value;
      }
      return null;
    };
    const flattenTree = (items, parentPath, nodes) => {
      let count = 0;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const rawId = idOf(item);
        const rawName = nameOf(item);
        if (rawId === undefined || rawId === null || !rawName) continue;
        const id = String(rawId);
        const label = String(rawName).trim();
        if (!id || !label) continue;
        const children = childArrayOf(item);
        const path = parentPath.concat([{ id: id, label: label }]);
        const declaredLeaf = item.last_category ?? item.lastCategory ?? item.leaf;
        nodes.set(id, {
          id: id,
          label: label,
          path: path,
          leaf: typeof declaredLeaf === 'boolean' ? declaredLeaf : !children
        });
        count += 1;
        if (children) count += flattenTree(children, path, nodes);
      }
      return count;
    };

    const visited = new WeakSet();
    const scanDeadline = Date.now() + 15000;
    let scanned = 0;
    let bestTree = null;
    const scan = (value, depth) => {
      if (!value || typeof value !== 'object' || depth > 10 || scanned > 200000) return;
      if (Date.now() > scanDeadline) return;
      if (visited.has(value)) return;
      visited.add(value);
      scanned += 1;
      if (Array.isArray(value)) {
        for (const item of value) scan(item, depth + 1);
        return;
      }
      if (value.keygen === 'category_id' && Array.isArray(value.data)) {
        const nodes = new Map();
        const size = flattenTree(value.data, [], nodes);
        if (size > 0) {
          if (!bestTree || size >= bestTree.size) bestTree = { size: size, nodes: nodes };
          return;
        }
      }
      for (const key of Object.keys(value)) {
        if (key === '_owner' || key === 'return' || key === 'child' || key === 'sibling'
          || key === 'stateNode' || key === 'ref' || key === 'alternate') continue;
        scan(value[key], depth + 1);
      }
    };

    const panelRoots = [...document.querySelectorAll(
      '[class*="panelWrapper"],[class*="panel_"],[class*="itemContent"],[class*="category"]',
    )].slice(0, 60);
    for (const element of panelRoots) {
      if (bestTree || Date.now() > scanDeadline) break;
      for (const key of Object.keys(element)) {
        if (!key.startsWith('__reactFiber$') && !key.startsWith('__reactProps$')) continue;
        let fiber = element[key];
        for (let depth = 0; fiber && depth < 20 && !bestTree; depth += 1, fiber = fiber.return) {
          scan(fiber.memoizedProps, 0);
          scan(fiber.memoizedState, 0);
        }
      }
    }
    if (bestTree) {
      for (const entry of bestTree.nodes.values()) remember(entry);
    }
    const pageDataCount = collected.size;

    // 2) DOM 兜底：逐级展开页面上的类目节点。
    const labelOf = (node) => {
      const direct = [...node.childNodes]
        .filter((child) => child.nodeType === 3)
        .map((child) => (child.textContent || '').trim())
        .filter(Boolean).join(' ');
      if (direct) return direct;
      const labelled = node.querySelector('[class*="label"],[class*="name"],span');
      const candidate = (labelled?.textContent || node.textContent || '').trim().replace(/\\s+/g, ' ');
      return candidate.length > 40 ? candidate.slice(0, 40) : candidate;
    };
    const collectDom = () => {
      for (const node of document.querySelectorAll('[data-category-id]')) {
        const id = (node.getAttribute('data-category-id') || '').trim();
        if (!id) continue;
        const label = labelOf(node);
        if (!label) continue;
        const path = [];
        for (let parent = node; parent; parent = parent.parentElement) {
          if (!parent.getAttribute || !parent.hasAttribute('data-category-id')) continue;
          const parentId = parent.getAttribute('data-category-id');
          const parentLabel = labelOf(parent);
          if (!parentId || !parentLabel) continue;
          path.unshift({ id: parentId, label: parentLabel });
        }
        remember({ id: id, label: label, path: path, leaf: !node.querySelector('[data-category-id]') });
      }
    };
    const expandOnce = () => {
      const toggles = [...document.querySelectorAll(
        '[class*="arrow"],[class*="caret"],[class*="expand"],[class*="switch"]',
      )].filter(visible).slice(0, 200);
      for (const toggle of toggles) {
        try { toggle.click(); } catch (error) { void error; }
      }
      return toggles.length;
    };

    collectDom();
    let rounds = 0;
    let exhausted = true;
    for (rounds = 0; rounds < 6; rounds += 1) {
      const before = collected.size;
      if (!expandOnce()) break;
      await wait(350);
      collectDom();
      if (collected.size === before) break;
    }
    if (rounds >= 6) exhausted = false;

    const maximum = 20000;
    const categories = [...collected.values()];
    // 紫鸟 CLI 只把字符串结果原样返回，必须自行序列化。
    return JSON.stringify({
      ok: categories.length > 0,
      source: pageDataCount > 0 ? 'page-data' : 'dom',
      nodeCount: categories.length,
      truncated: !exhausted || categories.length > maximum,
      categories: categories.slice(0, maximum).map((item) => ({
        id: item.id,
        label: item.label,
        path: item.path || [],
        leaf: item.leaf,
      })),
    });
  })()`;
}
