import { basename } from "node:path";
import type { BrowserExecutionIdentity } from "@commerce/contracts";
import { maintenanceSourceMismatches } from "../cn46-source.js";
import { StoreRequestError } from "../errors.js";
import { isSupportedPublicationCategory, normalizeCategoryCatalog, normalizeSheinRuleSet } from "../rules.js";
import type {
  BrowserActionResult,
  Cn46BackfillPlan,
  MaintenanceSubmissionResult,
  OnlineCatalogSkc,
  OnlineCatalogSku,
  OnlineProductList,
  OnlineProductSnapshot,
  OnlineProductSummary,
  OnlineSkcPricingSnapshot,
  OnlineSkcSnapshotList,
  PlatformPublicationObservation,
  SheinCategorySuggestion,
  StoreCategoryCatalog,
  StorePlatformRuleSet,
} from "../types.js";
import {
  collectPublicationMediaTasks,
  createOpenApiMediaOps,
  mediaUploadKey,
  parseEnabledSkus,
  parseVariantAxes,
  receiptId,
  type ParsedPublicationSku,
  type ParsedVariantAxis,
  type ParsedVariantValue,
} from "./media.js";
import {
  asRecord,
  clean,
  finiteNumber,
  pickLocalizedText,
  type OpenApiTransport,
} from "./oauth.js";
import type {
  FlattenedCategoryNode,
  SheinDocumentStateItem,
  SheinOpenApiPublicationStepInput,
  SheinOpenApiStoreCredentials,
  SheinOpenApiWarehouse,
  SheinPublishFillInStandard,
  SheinPublishOrEditResult,
  SheinPublishQuota,
  StagedOpenApiPublication,
} from "./types.js";

function describeSpuInfoFailure(error: unknown) {
  const requestError = error instanceof StoreRequestError ? error : undefined;
  const httpStatus = finiteNumber(requestError?.details.status) ?? null;
  const code = clean(requestError?.details.sheinCode);
  const errorCode = requestError?.code ?? "unexpected_error";
  const detail = requestError?.message ?? "";
  // Upstream messages can echo credentials. Log a fixed description of the failure.
  let message = "SPU detail request failed.";
  if (errorCode === "shein_openapi_network_error") {
    message = "Network request failed.";
  } else if (httpStatus === 429 || /rate.limit|too many requests|限流|请求过于频繁/i.test(`${code} ${detail}`)) {
    message = "SHEIN OpenAPI rate limit exceeded.";
  } else if (httpStatus === 401 || httpStatus === 403
    || /unauthori[sz]ed|forbidden|invalid (?:signature|token)|token expired|鉴权|签名错误|授权失败/i.test(`${code} ${detail}`)) {
    message = "SHEIN OpenAPI authentication or authorization failed.";
  }
  const sheinCode = /^\d{1,12}$/.test(code) ? code : null;
  return { httpStatus, errorCode, sheinCode, message };
}

export function collectSpuSkuCodes(rawInfo: unknown): string[] {
  const info = asRecord(rawInfo);
  const skcList = Array.isArray(info.skcInfoList) ? info.skcInfoList.map(asRecord) : [];
  const codes = new Set<string>();
  for (const skc of skcList) {
    const skuList = Array.isArray(skc.skuInfoList) ? skc.skuInfoList.map(asRecord) : [];
    for (const sku of skuList) {
      const code = clean(sku.skuCode);
      if (code) codes.add(code);
    }
  }
  return [...codes];
}

export function collectStockBySku(
  rawStockInfo: unknown,
  target: Map<string, Array<{ warehouseCode: string; inventory: number }>>,
): void {
  const pushSkuList = (rawSkuList: unknown) => {
    const skuList = Array.isArray(rawSkuList) ? rawSkuList : [];
    for (const rawSku of skuList) {
      const sku = asRecord(rawSku);
      const skuCode = clean(sku.skuCode ?? sku.sku_code);
      if (!skuCode) continue;
      const whList = Array.isArray(sku.warehouseInventoryList ?? sku.warehouse_inventory_list)
        ? ((sku.warehouseInventoryList ?? sku.warehouse_inventory_list) as unknown[]).map(asRecord)
        : [];
      const entries = whList.flatMap((wh) => {
        const warehouseCode = clean(wh.warehouseCode ?? wh.warehouse_code);
        const inventory = finiteNumber(
          wh.usableInventory ?? wh.inventoryQuantity ?? wh.usable_inventory ?? wh.inventory_quantity,
        );
        return warehouseCode && inventory !== undefined ? [{ warehouseCode, inventory }] : [];
      });
      if (entries.length) {
        target.set(skuCode, [...(target.get(skuCode) ?? []), ...entries]);
      } else {
        const directInventory = finiteNumber(
          sku.usableInventory ?? sku.inventoryQuantity ?? sku.usable_inventory ?? sku.inventory_quantity,
        );
        if (directInventory !== undefined) {
          target.set(skuCode, [...(target.get(skuCode) ?? []), { warehouseCode: "default", inventory: directInventory }]);
        }
      }
    }
  };

  if (Array.isArray(rawStockInfo)) {
    for (const group of rawStockInfo) {
      const rec = asRecord(group);
      const goodsInventory = Array.isArray(rec.goodsInventory) ? rec.goodsInventory : [];
      if (goodsInventory.length > 0) {
        for (const item of goodsInventory) {
          pushSkuList(asRecord(item).skuList);
        }
      } else if (Array.isArray(rec.skuList)) {
        pushSkuList(rec.skuList);
      } else if (rec.skuCode || rec.sku_code) {
        pushSkuList([rec]);
      }
    }
    return;
  }

  const record = asRecord(rawStockInfo);
  if (Array.isArray(record.goodsInventory)) {
    for (const item of record.goodsInventory) {
      pushSkuList(asRecord(item).skuList);
    }
  } else if (Array.isArray(record.skuList)) {
    pushSkuList(record.skuList);
  } else if (Array.isArray(record.data)) {
    collectStockBySku(record.data, target);
  }
}

export function normalizeSheinFirstShelfTime(raw: unknown): string | null {
  const text = clean(raw);
  if (!text || text === "0") return null;
  if (/^1970[-/]0?1[-/]0?1/.test(text)) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(text)
    ? `${text.replace(" ", "T")}${text.length === 16 ? ":00" : ""}+08:00`
    : text;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return null;
  const parsed = new Date(ms);
  if (parsed.getUTCFullYear() <= 1971) return null;
  return parsed.toISOString();
}

export function isRegularFootwearSize(size: string): boolean {
  const match = /^(?:CN|EU)\s*(\d+(?:\.\d+)?)$/i.exec(size.trim());
  if (!match) return true;
  const numeric = Number(match[1]);
  if (!Number.isFinite(numeric)) return true;
  return numeric >= 35 && numeric <= 46;
}

function compareSizeLabels(left: string, right: string): number {
  const leftNum = /(\d+(?:\.\d+)?)/.exec(left);
  const rightNum = /(\d+(?:\.\d+)?)/.exec(right);
  if (leftNum && rightNum) {
    const diff = Number(leftNum[1]) - Number(rightNum[1]);
    if (diff !== 0) return diff;
  }
  return left.localeCompare(right);
}

function pickSkcMainImageUrl(skc: Record<string, unknown>): string {
  const imageGroup = asRecord(skc.image_info);
  const rawList =
    skc.skcImageInfoList
    ?? skc.imageInfoList
    ?? imageGroup.image_info_list
    ?? skc.siteDetailImageInfoList;
  const images = Array.isArray(rawList) ? rawList.map(asRecord) : [];
  const main = images.find((img) => {
    const t = clean(img.imageType ?? img.image_type).toUpperCase();
    return t === "1" || t === "MAIN";
  });
  const candidate = main ?? images[0];
  return clean(candidate?.imageUrl ?? candidate?.image_url ?? candidate?.url);
}

function pickSkcTitle(skc: Record<string, unknown>, spuFallback: string): string {
  const fromSkc =
    pickLocalizedText(skc.skcTitle, ["title", "name", "productName"], ["en", "zh-cn"])
    || pickLocalizedText(skc.multiLanguageNameList, ["name", "title"], ["en", "zh-cn"])
    || (typeof skc.skcTitle === "string" ? clean(skc.skcTitle) : "")
    || clean(skc.title ?? skc.goodsName ?? skc.productName);
  return fromSkc || spuFallback;
}

export function mapSheinSpuInfoToCatalogSkcs(
  rawSpuInfo: unknown,
  input: {
    spu?: string;
    itemCode?: string;
    title?: string;
    stockBySku?: Map<string, Array<{ warehouseCode: string; inventory: number }>>;
  } = {},
): OnlineCatalogSkc[] {
  const info = asRecord(rawSpuInfo);
  const spu = clean(info.spuName ?? info.spu_name ?? input.spu);
  if (!spu) return [];
  const categoryId = clean(info.categoryId ?? info.category_id);
  const spuTitleFallback =
    pickLocalizedText(info.multiLanguageNameList, ["name", "title"], ["en", "zh-cn"])
    || pickLocalizedText(info.spuMultiNameList, ["name", "title", "productName"], ["en", "zh-cn"])
    || clean(info.productName ?? info.goodsName ?? info.title ?? input.title);
  const spuProductCode = clean(info.supplierCode ?? info.supplier_code ?? input.itemCode);
  const spuFirstShelfFallback = normalizeSheinFirstShelfTime(
    info.firstShelfTime ?? info.first_shelf_time ?? info.shelfTime ?? info.shelf_time,
  );
  const skcList = Array.isArray(info.skcInfoList) ? info.skcInfoList.map(asRecord) : [];
  const result: OnlineCatalogSkc[] = [];

  for (const skc of skcList) {
    const skcName = clean(skc.skcName ?? skc.skc_name);
    if (!skcName) continue;
    const productCode = clean(skc.supplierCode ?? skc.supplier_code) || spuProductCode;
    const color =
      pickLocalizedText(skc.attributeValueMultiList, ["attributeValueName"], ["zh-cn", "en"])
      || clean(skc.attributeValueId)
      || skcName;
    const title = pickSkcTitle(skc, spuTitleFallback);
    const imageUrl = pickSkcMainImageUrl(skc);

    const shelfList = Array.isArray(skc.shelfStatusInfoList) ? skc.shelfStatusInfoList.map(asRecord) : [];
    const usShelfEntries = shelfList.filter((entry) => {
      const site = clean(entry.siteAbbr ?? entry.site_abbr).toLowerCase();
      return site === "shein-us";
    });
    const scopedShelfEntries = usShelfEntries.length > 0 ? usShelfEntries : shelfList;
    const skuList = Array.isArray(skc.skuInfoList) ? skc.skuInfoList.map(asRecord) : [];

    const isOnline =
      scopedShelfEntries.length > 0
        ? scopedShelfEntries.some((entry) => Number(entry.shelfStatus ?? entry.shelf_status) === 1)
        : skuList.some((sku) => Number(sku.mallState ?? sku.mall_state) === 1);

    const shelfTimes: string[] = [];
    for (const entry of scopedShelfEntries) {
      const candidate = normalizeSheinFirstShelfTime(
        entry.firstShelfTime ?? entry.first_shelf_time ?? entry.shelfTime ?? entry.shelf_time,
      );
      if (candidate) shelfTimes.push(candidate);
    }
    const skcFirstShelfFallback = normalizeSheinFirstShelfTime(
      skc.firstShelfTime ?? skc.first_shelf_time ?? skc.shelfTime ?? skc.shelf_time,
    );
    if (skcFirstShelfFallback) shelfTimes.push(skcFirstShelfFallback);
    if (shelfTimes.length === 0 && spuFirstShelfFallback) {
      shelfTimes.push(spuFirstShelfFallback);
    }
    shelfTimes.sort((a, b) => a.localeCompare(b));
    const firstShelfTime = shelfTimes[0] ?? null;

    const skus: OnlineCatalogSku[] = [];
    const usdCosts: number[] = [];
    let totalInventory = 0;

    for (const sku of skuList) {
      const skuCode = clean(sku.skuCode ?? sku.sku_code);
      const supplierSku = clean(sku.supplierSku ?? sku.supplier_sku);
      const saleAttrs = Array.isArray(sku.saleAttributeList) ? sku.saleAttributeList.map(asRecord) : [];
      const sizeLabels = saleAttrs
        .map((attr) => pickLocalizedText(attr.attributeValueMultiList, ["attributeValueName"], ["zh-cn", "en"]))
        .filter(Boolean);
      const size =
        sizeLabels.find((label) => /^(?:CN|EU|US)\s*\d+/i.test(label))
        ?? sizeLabels[0]
        ?? clean(sku.size);

      const costList = Array.isArray(sku.costInfoList) ? sku.costInfoList.map(asRecord) : [];
      const usdCost = costList.find(
        (c) => clean(c.currency).toUpperCase() === "USD" && finiteNumber(c.costPrice ?? c.cost_price) !== undefined,
      );
      const fallbackCost = costList.find((c) => finiteNumber(c.costPrice ?? c.cost_price) !== undefined);
      const pickedCost = usdCost ?? fallbackCost;
      const costPrice = pickedCost ? (finiteNumber(pickedCost.costPrice ?? pickedCost.cost_price) ?? null) : null;
      const currency = pickedCost ? clean(pickedCost.currency).toUpperCase() : "";
      if (usdCost) {
        const val = finiteNumber(usdCost.costPrice ?? usdCost.cost_price);
        if (val !== undefined) usdCosts.push(val);
      }

      const skuStockEntries = skuCode ? input.stockBySku?.get(skuCode) : undefined;
      const reported = skuStockEntries?.length
        ? skuStockEntries.reduce((sum, entry) => sum + entry.inventory, 0)
        : finiteNumber(sku.usableInventory ?? sku.inventoryNum ?? sku.inventory_num);
      const inventory = reported === undefined ? null : Math.max(0, Math.round(reported));
      if (inventory !== null) totalInventory += inventory;

      skus.push({
        skuCode,
        supplierSku,
        size,
        costPrice,
        currency,
        inventory,
        isRegularSize: isRegularFootwearSize(size),
      });
    }

    const regularSkus = skus.filter((sku) => sku.isRegularSize);
    const sizeBasis = regularSkus.length > 0 ? regularSkus : skus;
    const stockBySize = new Map<string, number | null>();
    for (const sku of sizeBasis) {
      const normalizedSize = (sku.size || "DEFAULT").toUpperCase();
      const previous = stockBySize.get(normalizedSize);
      stockBySize.set(normalizedSize, previous === null || sku.inventory === null
        ? null : (previous ?? 0) + sku.inventory);
    }
    const regularSizeCount = stockBySize.size;
    let inStockRegularSizeCount = 0;
    const outOfStockSizes: string[] = [];
    for (const [size, inv] of stockBySize.entries()) {
      if (inv === null) continue;
      if (inv > 0) {
        inStockRegularSizeCount += 1;
      } else {
        outOfStockSizes.push(size);
      }
    }
    outOfStockSizes.sort(compareSizeLabels);

    const minCostUsd = usdCosts.length > 0 ? Math.min(...usdCosts) : null;

    result.push({
      spu,
      skc: skcName,
      productCode,
      title,
      imageUrl,
      categoryId,
      color,
      shelfStatus: isOnline ? "online" : "offline",
      firstShelfTime,
      skus,
      minCostUsd,
      totalInventory,
      regularSizeCount,
      inStockRegularSizeCount,
      outOfStockSizes,
    });
  }

  return result;
}

export interface SkcMainAndPpPricing {
  mainPriceUsd: number | null;
  ppPriceUsd: number | null;
  mainInventory: number;
  ppInventory: number;
  totalInventory: number;
  regularSizePricesUsd: number[];
}

/**
 * Separates main-size quote from PP-size (~50% quote, CN32 or smallest regular size)
 * on an SKC's SKU rows. Main price picks the mode rounded to cents (tie-break highest
 * price so $0.01 rounding diffs like [28.74, 28.75] resolve deterministically to 28.75).
 */
export function extractSkcMainAndPpPricing(skus: readonly OnlineCatalogSku[]): SkcMainAndPpPricing {
  const usdSkus = skus.filter(
    (sku) =>
      (sku.currency === "" || sku.currency.toUpperCase() === "USD")
      && typeof sku.costPrice === "number"
      && Number.isFinite(sku.costPrice)
      && sku.costPrice > 0,
  );
  if (usdSkus.length === 0) {
    const totalInventory = skus.reduce((sum, sku) => sum + (sku.inventory ?? 0), 0);
    return {
      mainPriceUsd: null,
      ppPriceUsd: null,
      mainInventory: totalInventory,
      ppInventory: 0,
      totalInventory,
      regularSizePricesUsd: [],
    };
  }

  const maxUsd = Math.max(...usdSkus.map((sku) => sku.costPrice!));
  const ppThreshold = maxUsd * 0.65;
  const isPpPrice = (price: number | null | undefined, currency: string): boolean =>
    (currency === "" || currency.toUpperCase() === "USD")
    && typeof price === "number"
    && Number.isFinite(price)
    && price > 0
    && price <= ppThreshold;

  const ppSkus = usdSkus.filter((sku) => isPpPrice(sku.costPrice, sku.currency));
  const mainPool = usdSkus.filter((sku) => !isPpPrice(sku.costPrice, sku.currency));
  const effectiveMainPool = mainPool.length > 0 ? mainPool : usdSkus;

  const pickModeHighest = (pool: readonly OnlineCatalogSku[]): number | null => {
    if (pool.length === 0) return null;
    const counts = new Map<number, number>();
    for (const sku of pool) {
      const rounded = Math.round(sku.costPrice! * 100) / 100;
      counts.set(rounded, (counts.get(rounded) ?? 0) + 1);
    }
    let bestPrice: number | null = null;
    let bestCount = -1;
    for (const [price, count] of counts.entries()) {
      if (count > bestCount || (count === bestCount && (bestPrice === null || price > bestPrice))) {
        bestPrice = price;
        bestCount = count;
      }
    }
    return bestPrice;
  };

  const mainPriceUsd = pickModeHighest(effectiveMainPool);
  const ppPriceUsd =
    ppSkus.length > 0
      ? Math.min(...ppSkus.map((sku) => Math.round(sku.costPrice! * 100) / 100))
      : null;

  let mainInventory = 0;
  let ppInventory = 0;
  for (const sku of skus) {
    if (isPpPrice(sku.costPrice, sku.currency)) {
      ppInventory += sku.inventory ?? 0;
    } else {
      mainInventory += sku.inventory ?? 0;
    }
  }

  const regularSizePricesUsd = [
    ...new Set(
      effectiveMainPool
        .filter((sku) => sku.isRegularSize)
        .map((sku) => Math.round(sku.costPrice! * 100) / 100),
    ),
  ].sort((a, b) => a - b);

  return {
    mainPriceUsd,
    ppPriceUsd,
    mainInventory,
    ppInventory,
    totalInventory: mainInventory + ppInventory,
    regularSizePricesUsd,
  };
}

export function sanitizeSheinProductInfo(raw: unknown): string {
  const text = clean(raw)
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...text].slice(0, 1000).join("");
}

export function parseSheinCategorySuggestionRows(rawData: unknown): SheinCategorySuggestion[] {
  if (!Array.isArray(rawData)) return [];
  const seen = new Set<string>();
  const items: SheinCategorySuggestion[] = [];
  for (const raw of rawData) {
    const row = asRecord(raw);
    const categoryId = clean(row.categoryId ?? row.category_id);
    if (!categoryId || seen.has(categoryId)) continue;
    seen.add(categoryId);
    const order = finiteNumber(row.order);
    const vote = finiteNumber(row.vote);
    items.push({
      categoryId,
      ...(order !== undefined ? { order } : {}),
      ...(vote !== undefined ? { vote } : {}),
    });
  }
  return items.sort((left, right) => {
    if (left.order !== undefined || right.order !== undefined) {
      if (left.order === undefined) return 1;
      if (right.order === undefined) return -1;
      if (left.order !== right.order) return left.order - right.order;
    }
    if (left.vote !== undefined || right.vote !== undefined) {
      if (left.vote === undefined) return 1;
      if (right.vote === undefined) return -1;
      if (left.vote !== right.vote) return right.vote - left.vote;
    }
    return 0;
  });
}

export function flattenSheinCategoryTree(
  rawNodes: unknown,
): { catalog: StoreCategoryCatalog; byId: Map<string, FlattenedCategoryNode> } {
  const byId = new Map<string, FlattenedCategoryNode>();

  const walk = (nodes: unknown, parentPath: Array<{ id?: string; label: string }>) => {
    if (!Array.isArray(nodes)) return;
    for (const raw of nodes) {
      const node = asRecord(raw);
      const id = clean(node.category_id ?? node.categoryId ?? node.id);
      const label = clean(node.category_name ?? node.categoryName ?? node.name);
      if (!id || !label) continue;
      const children = Array.isArray(node.children) ? node.children : [];
      const leaf =
        typeof node.last_category === "boolean"
          ? node.last_category
          : typeof node.lastCategory === "boolean"
            ? node.lastCategory
            : children.length === 0;
      const productTypeId = finiteNumber(node.product_type_id ?? node.productTypeId);
      const path = [...parentPath, { id, label }];
      const entry: FlattenedCategoryNode = {
        id,
        label,
        leaf,
        ...(productTypeId !== undefined ? { productTypeId } : {}),
        path,
      };
      const existing = byId.get(id);
      if (!existing || path.length > existing.path.length) {
        byId.set(id, entry);
      }
      if (children.length) walk(children, path);
    }
  };

  walk(rawNodes, []);
  const categories = [...byId.values()].map((item) => ({
    id: item.id,
    label: item.label,
    leaf: item.leaf,
    path: item.path,
  }));
  const catalog = normalizeCategoryCatalog(
    {
      source: "openapi",
      truncated: false,
      nodeCount: categories.length,
      categories,
    },
    "shein-openapi-category-catalog-1",
  );
  return { catalog, byId };
}

export function mapSheinAttributeTemplateToRuleSet(
  rawGroups: unknown,
  input: {
    categoryId: string;
    categoryLabel: string;
    path?: Array<{ id?: string; label: string }>;
    scope?: "publication" | "catalog";
  },
): StorePlatformRuleSet {
  const group = Array.isArray(rawGroups) ? asRecord(rawGroups[0]) : asRecord(rawGroups);
  const infos = Array.isArray(group.attribute_infos) ? group.attribute_infos.map(asRecord) : [];
  const fields: Array<Record<string, unknown>> = [];
  const variantAxes: Array<Record<string, unknown>> = [];

  for (const info of infos) {
    const id = clean(info.attribute_id);
    const label = clean(info.attribute_name);
    if (!id || !label) continue;
    const labelEn = clean(info.attribute_name_en);
    const values = Array.isArray(info.attribute_value_info_list)
      ? info.attribute_value_info_list.map(asRecord)
      : [];
    const options = values.flatMap((value) => {
      const valueId = clean(value.attribute_value_id);
      const valueLabel = clean(value.attribute_value);
      if (!valueId || !valueLabel) return [];
      const valueLabelEn = clean(value.attribute_value_en);
      const groups = Array.isArray(value.attribute_value_group_list)
        ? value.attribute_value_group_list.map(asRecord)
        : [];
      const group0 = groups[0];
      const groupId = group0 ? clean(group0.id) : "";
      const groupLabel = group0 ? clean(group0.name || group0.multi_name) : "";
      return [
        {
          id: valueId,
          label: valueLabel,
          ...(valueLabelEn ? { labelEn: valueLabelEn } : {}),
          ...(groupId ? { groupId, ...(groupLabel ? { groupLabel } : {}) } : {}),
        },
      ];
    });

    const requirement =
      Number(info.attribute_status) === 3
        ? "required"
        : info.attribute_doc
          ? "recommended"
          : "optional";

    if (Number(info.attribute_mode) === 2 || Number(info.attribute_type) === 1) {
      variantAxes.push({
        id,
        label,
        ...(labelEn ? { labelEn } : {}),
        requirement,
        options,
      });
      continue;
    }

    const hasOptions = options.length > 0;
    fields.push({
      id,
      label,
      ...(labelEn ? { labelEn } : {}),
      control: hasOptions ? "select" : Number(info.attribute_type) === 2 ? "number" : "text",
      required: requirement === "required",
      requirement,
      ...(hasOptions
        ? {
            options: options.map((option) => option.id),
            optionLabels: Object.fromEntries(
              options.map((option) => [
                option.id,
                option.labelEn && option.labelEn !== option.label
                  ? `${option.label} / ${option.labelEn}`
                  : option.label,
              ]),
            ),
          }
        : {}),
    });
  }

  const sortedAxes = variantAxes
    .slice()
    .sort((left, right) => {
      const rank = (axis: Record<string, unknown>) => (/颜色|color/i.test(clean(axis.label)) ? 0 : 1);
      return rank(left) - rank(right);
    })
    .map((axis, index) => ({
      ...axis,
      role: index === 0 ? "main" : "other",
      supportsImages: index === 0,
    }));

  return normalizeSheinRuleSet(
    {
      title: {
        mode: input.scope === "catalog" ? "structured" : "legacy",
        language: "en",
        maxLength: 150,
      },
      categories: [
        {
          id: input.categoryId,
          label: input.categoryLabel,
          path: input.path?.length ? input.path : [{ id: input.categoryId, label: input.categoryLabel }],
        },
      ],
      fields,
      variantAxes: sortedAxes,
      media: {
        maximumCount: 11,
      },
    },
    "shein-openapi-rules-1",
  );
}

export function mapSheinSearchProductRows(rawRows: unknown): OnlineProductSummary[] {
  if (!Array.isArray(rawRows)) return [];
  const items: OnlineProductSummary[] = [];
  for (const raw of rawRows) {
    const row = asRecord(raw);
    const spu = clean(row.spuName ?? row.spu_name);
    if (!spu) continue;
    const skcList = Array.isArray(row.skcList) ? row.skcList.map(asRecord) : [];
    const itemCode =
      clean(row.supplierCode ?? row.supplier_code)
      || skcList.map((skc) => clean(skc.supplierCode ?? skc.supplier_code)).find(Boolean)
      || "";
    if (!itemCode) continue;
    const title = pickLocalizedText(
      skcList.flatMap((skc) => (Array.isArray(skc.skcTitle) ? skc.skcTitle : [])),
      ["title", "productName"],
      ["en", "zh-cn"],
    );
    items.push({
      spu,
      itemCode,
      ...(title ? { title: title.slice(0, 300) } : {}),
    });
  }
  return items;
}

export function mapSheinSpuInfoToSnapshot(
  rawInfo: unknown,
  input: {
    spu: string;
    itemCode: string;
    warehouses?: SheinOpenApiWarehouse[];
    stockBySku?: Map<string, Array<{ warehouseCode: string; inventory: number }>>;
  },
): OnlineProductSnapshot {
  const info = asRecord(rawInfo);
  const observedSpu = clean(info.spuName);
  const skcList = Array.isArray(info.skcInfoList) ? info.skcInfoList.map(asRecord) : [];
  const observedItemCode =
    clean(info.supplierCode)
    || skcList.map((skc) => clean(skc.supplierCode)).find(Boolean)
    || "";

  if (observedSpu !== input.spu || observedItemCode !== input.itemCode) {
    throw new StoreRequestError(
      "product_identity_mismatch",
      `SHEIN spu-info identity mismatch: expected ${input.spu}/${input.itemCode}, got ${observedSpu || "(empty)"}/${observedItemCode || "(empty)"}.`,
      409,
      { observedSpu, observedItemCode },
    );
  }

  const warehouseNameByCode = new Map(
    (input.warehouses ?? []).map((wh) => [wh.warehouseCode, wh.warehouseName]),
  );

  const sizeSet = new Set<string>();
  let anyOnline = false;

  const colors: OnlineProductSnapshot["colors"] = skcList.map((skc) => {
    const color =
      pickLocalizedText(skc.attributeValueMultiList, ["attributeValueName"], ["zh-cn", "en"])
      || clean(skc.attributeValueId)
      || clean(skc.skcName);
    const skcName = clean(skc.skcName);
    const shelfList = Array.isArray(skc.shelfStatusInfoList) ? skc.shelfStatusInfoList.map(asRecord) : [];
    const skuList = Array.isArray(skc.skuInfoList) ? skc.skuInfoList.map(asRecord) : [];
    const isOnline =
      shelfList.some((entry) => Number(entry.shelfStatus) === 1)
      || skuList.some((sku) => Number(sku.mallState) === 1);
    if (isOnline) anyOnline = true;

    const sizePackages: NonNullable<OnlineProductSnapshot["colors"][number]["sizePackages"]> = [];
    let cn32Sku: Record<string, unknown> | undefined;

    for (const sku of skuList) {
      const saleAttrs = Array.isArray(sku.saleAttributeList) ? sku.saleAttributeList.map(asRecord) : [];
      const sizeLabels = saleAttrs
        .map((attr) => pickLocalizedText(attr.attributeValueMultiList, ["attributeValueName"], ["zh-cn", "en"]))
        .filter(Boolean);
      const size = sizeLabels.find((label) => /^CN\d+$/i.test(label)) ?? sizeLabels[0] ?? "";
      if (!size) continue;
      sizeSet.add(size);

      const pkg = extractSkuPackage(sku);
      sizePackages.push({
        size,
        ...(pkg ? { package: pkg } : {}),
      });

      if (size.toUpperCase() === "CN32" && !cn32Sku) {
        cn32Sku = sku;
      }
    }

    let cn32: OnlineProductSnapshot["colors"][number]["cn32"];
    if (cn32Sku) {
      const costList = Array.isArray(cn32Sku.costInfoList) ? cn32Sku.costInfoList.map(asRecord) : [];
      const cnyCost = costList.find(
        (c) => clean(c.currency).toUpperCase() === "CNY" && finiteNumber(c.costPrice) !== undefined,
      );
      const fallbackCost = costList.find((c) => finiteNumber(c.costPrice) !== undefined);
      const pickedCost = cnyCost ?? fallbackCost;
      const pkg = extractSkuPackage(cn32Sku);
      const skuCode = clean(cn32Sku.skuCode);
      const skuStocks = skuCode ? (input.stockBySku?.get(skuCode) ?? []) : [];
      const warehouses = skuStocks.map((entry) => ({
        name: warehouseNameByCode.get(entry.warehouseCode) ?? entry.warehouseCode,
        inventory: entry.inventory,
      }));
      cn32 = {
        ...(pickedCost ? { price: String(pickedCost.costPrice) } : {}),
        ...(pkg ? { package: pkg } : {}),
        warehouses,
      };
    }

    return {
      color,
      skc: skcName,
      status: isOnline ? "online" : "offline",
      sizePackages,
      ...(cn32 ? { cn32 } : {}),
    };
  });

  return {
    spu: observedSpu,
    itemCode: observedItemCode,
    productStatus: anyOnline ? "online" : "offline",
    sizes: [...sizeSet],
    colors,
  };
}

function extractSkuPackage(sku: Record<string, unknown>) {
  const sellerWeight = asRecord(sku.sellerSkuWeight);
  const weightGrams = finiteNumber(sku.weight ?? sellerWeight.weight);
  const length = finiteNumber(sku.length ?? sellerWeight.length);
  const width = finiteNumber(sku.width ?? sellerWeight.width);
  const height = finiteNumber(sku.height ?? sellerWeight.height);
  if (weightGrams === undefined && length === undefined && width === undefined && height === undefined) {
    return undefined;
  }
  return {
    ...(weightGrams !== undefined ? { weightGrams } : {}),
    dimensionsCm: {
      ...(length !== undefined ? { length } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    },
    unit: "cm" as const,
  };
}

export function parseSheinDocumentStateRows(rawData: unknown): SheinDocumentStateItem[] {
  if (!Array.isArray(rawData)) return [];
  const items: SheinDocumentStateItem[] = [];
  for (const raw of rawData) {
    const row = asRecord(raw);
    const spuName = clean(row.spuName ?? row.spu_name);
    if (!spuName) continue;
    const version = clean(row.version) || undefined;
    const rawSkcs = Array.isArray(row.skcList ?? row.skc_list)
      ? ((row.skcList ?? row.skc_list) as unknown[])
      : [];
    const skcList = rawSkcs.map((entry) => {
      const skc = asRecord(entry);
      const rawReasons = Array.isArray(skc.failedReason ?? skc.failed_reason)
        ? ((skc.failedReason ?? skc.failed_reason) as unknown[])
        : [];
      const failedReason = rawReasons
        .map((r) => {
          if (typeof r === "string") return clean(r);
          const rec = asRecord(r);
          return clean(rec.content ?? rec.reason ?? rec.msg);
        })
        .filter(Boolean);
      const documentSn = clean(skc.documentSn ?? skc.document_sn) || undefined;
      return {
        skcName: clean(skc.skcName ?? skc.skc_name),
        ...(documentSn ? { documentSn } : {}),
        documentState: Number(skc.documentState ?? skc.document_state),
        failedReason,
      };
    });
    items.push({
      spuName,
      ...(version ? { version } : {}),
      skcList,
    });
  }
  return items;
}

export function mapSheinDocumentStateToObservation(
  item: SheinDocumentStateItem,
): PlatformPublicationObservation {
  const states = item.skcList.map((skc) => skc.documentState).filter((state) => Number.isFinite(state));
  const reasons = [...new Set(item.skcList.flatMap((skc) => skc.failedReason).filter(Boolean))];
  if (!states.length) {
    return { state: "result_unknown", platformProductId: item.spuName };
  }
  if (states.some((state) => state === 3 || state === -1 || state === 4)) {
    return {
      state: "rejected",
      platformProductId: item.spuName,
      ...(reasons.length ? { reason: reasons.join("；") } : {}),
    };
  }
  if (states.some((state) => state === 1 || state === 5)) {
    return { state: "platform_processing", platformProductId: item.spuName };
  }
  if (states.every((state) => state === 2)) {
    return { state: "published", platformProductId: item.spuName };
  }
  return { state: "result_unknown", platformProductId: item.spuName };
}

function validatePublicationBasicInfo(content: unknown, productCodeFallback?: string): string[] {
  const record = asRecord(content);
  const mismatches: string[] = [];
  if (!clean(asRecord(record.title).value)) mismatches.push("title");
  if (!clean(asRecord(record.description).value)) mismatches.push("description");
  if (!clean(asRecord(record.productCode).value || productCodeFallback)) mismatches.push("productCode");
  return mismatches;
}

function validatePublicationVariants(content: unknown): string[] {
  const { colorAxis, all } = parseVariantAxes(content);
  const enabledSkus = parseEnabledSkus(content);
  const mismatches: string[] = [];
  if (!colorAxis) {
    mismatches.push("variant-axis:color");
    return mismatches;
  }
  for (const axis of all) {
    if (!axis.platformAttributeId || !axis.values.length) {
      mismatches.push(`variant-axis:${axis.axisCode}`);
      continue;
    }
    const selectedIds = new Set(
      enabledSkus.flatMap((sku) =>
        sku.selections.filter((sel) => sel.axisCode === axis.axisCode).map((sel) => sel.valueId),
      ),
    );
    for (const value of axis.values.filter((v) => selectedIds.has(v.valueId))) {
      if (!value.platformValueId && !value.platformValueLabel && !value.sourceLabel) {
        mismatches.push(`variant-value:${axis.axisCode}:${value.valueId}`);
      }
    }
  }
  return mismatches;
}

function validatePublicationSkus(content: unknown): string[] {
  const enabledSkus = parseEnabledSkus(content);
  if (!enabledSkus.length) return ["sku-matrix"];
  const mismatches: string[] = [];
  for (const sku of enabledSkus) {
    if (!sku.storeSku) mismatches.push("sku:empty");
    if (!Number.isFinite(sku.priceAmount) || sku.priceAmount <= 0) {
      mismatches.push(`price:${sku.storeSku || "unknown"}`);
    }
    if (!Number.isFinite(sku.inventory) || sku.inventory < 0) {
      mismatches.push(`inventory:${sku.storeSku || "unknown"}`);
    }
  }
  return mismatches;
}

function buildSaleAttributeObject(axis: ParsedVariantAxis, value: ParsedVariantValue): Record<string, unknown> {
  const attributeId = finiteNumber(axis.platformAttributeId) ?? axis.platformAttributeId;
  const numericValueId = finiteNumber(value.platformValueId);
  const isCustom = value.platformValueSource === "custom" || numericValueId === undefined;
  if (isCustom) {
    return {
      attribute_id: attributeId,
      custom_attribute_value: value.platformValueLabel || value.sourceLabel || value.valueId,
    };
  }
  return {
    attribute_id: attributeId,
    attribute_value_id: numericValueId,
  };
}

export function buildSheinPublishPayload(input: {
  categoryId: string;
  productTypeId: number;
  content: unknown;
  uploadedUrls: Map<string, string>;
  warehouseCode?: string;
  productCodeFallback?: string;
  attributeOptionsById?: ReadonlyMap<number, ReadonlySet<string>>;
}): { payload?: Record<string, unknown>; mismatches: string[] } {
  const mismatches: string[] = [];
  const record = asRecord(input.content);
  const title = clean(asRecord(record.title).value);
  const description = clean(asRecord(record.description).value);
  const productCode = clean(asRecord(record.productCode).value || input.productCodeFallback);
  if (!title) mismatches.push("title");
  if (!description) mismatches.push("description");
  if (!productCode) mismatches.push("productCode");

  const { colorAxis, sizeAxis } = parseVariantAxes(input.content);
  if (!colorAxis || !colorAxis.platformAttributeId) {
    mismatches.push("variant-axis:color");
  }
  const enabledSkus = parseEnabledSkus(input.content);
  if (!enabledSkus.length) {
    mismatches.push("sku-matrix");
  }

  const dynamicFields = asRecord(record.dynamicFields);
  let brandCode = "";
  const productAttributeList: Array<Record<string, unknown>> = [];
  for (const [fieldId, rawField] of Object.entries(dynamicFields)) {
    const field = asRecord(rawField);
    const rawValue = "value" in field ? field.value : rawField;
    if (rawValue === null || rawValue === undefined || rawValue === "") continue;
    if (fieldId === "brand" || rawValue === "no-brand") {
      if (fieldId === "brand" && clean(rawValue) && clean(rawValue) !== "no-brand") {
        brandCode = clean(rawValue);
      }
      continue;
    }
    const attrId = finiteNumber(fieldId);
    if (attrId === undefined) continue;
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    for (const item of values) {
      const text = clean(item);
      if (!text || text === "no-brand") continue;
      const numericVal = finiteNumber(text);
      const allowedOptionIds = input.attributeOptionsById?.get(attrId);
      const isPresetOptionId =
        allowedOptionIds !== undefined
          ? allowedOptionIds.has(text) && numericVal !== undefined && numericVal > 0
          : numericVal !== undefined
            && Number.isSafeInteger(numericVal)
            && numericVal > 0
            && numericVal <= 2_147_483_647;
      if (isPresetOptionId) {
        productAttributeList.push({
          attribute_id: attrId,
          attribute_value_id: numericVal,
        });
      } else {
        productAttributeList.push({
          attribute_id: attrId,
          attribute_value_id: 0,
          attribute_extra_value: text,
        });
      }
    }
  }

  const pkg = asRecord(record.package);
  const dims = asRecord(pkg.dimensionsCm);
  const weightGrams = finiteNumber(pkg.weightGrams) ?? 500;
  const length = String(finiteNumber(dims.length) ?? 25);
  const width = String(finiteNumber(dims.width) ?? 15);
  const height = String(finiteNumber(dims.height) ?? 10);

  const mediaTasks = collectPublicationMediaTasks(input.content);
  const skusByColor = new Map<string, ParsedPublicationSku[]>();
  for (const sku of enabledSkus) {
    const colorSel = colorAxis
      ? sku.selections.find((sel) => sel.axisCode === colorAxis.axisCode)?.valueId
      : sku.selections[0]?.valueId;
    const key = colorSel || "default";
    const list = skusByColor.get(key) ?? [];
    list.push(sku);
    skusByColor.set(key, list);
  }

  const skcList: Array<Record<string, unknown>> = [];
  for (const [colorValueId, colorSkus] of skusByColor.entries()) {
    const colorValue = colorAxis?.values.find((v) => v.valueId === colorValueId);
    if (!colorAxis || !colorValue) {
      mismatches.push(`variant-value:color:${colorValueId}`);
      continue;
    }
    const colorMediaTasks = mediaTasks.filter((task) => task.colorValueId === colorValueId);
    const imageInfoList: Array<Record<string, unknown>> = [];
    for (const task of colorMediaTasks) {
      if (task.restoreAfterPads) continue;
      const url =
        input.uploadedUrls.get(mediaUploadKey(task))
        ?? input.uploadedUrls.get(task.assetRef)
        ?? (/^https?:\/\//i.test(task.assetRef) ? task.assetRef : "");
      if (!url) {
        mismatches.push(`media:${colorValueId}:${basename(task.assetRef)}`);
        continue;
      }
      imageInfoList.push({
        image_sort: imageInfoList.length + 1,
        image_type: task.imageType,
        image_url: url,
      });
    }
    if (!imageInfoList.some((img) => img.image_type === 1)) {
      mismatches.push(`media-main:${colorValueId}`);
    }

    const skuList: Array<Record<string, unknown>> = [];
    for (const sku of colorSkus) {
      if (!sku.storeSku) {
        mismatches.push("sku:empty");
        continue;
      }
      if (!Number.isFinite(sku.priceAmount) || sku.priceAmount <= 0) {
        mismatches.push(`price:${sku.storeSku}`);
        continue;
      }
      if (!Number.isFinite(sku.inventory) || sku.inventory < 0) {
        mismatches.push(`inventory:${sku.storeSku}`);
        continue;
      }
      const saleAttributeList: Array<Record<string, unknown>> = [];
      if (sizeAxis && sizeAxis.platformAttributeId) {
        const sizeSel = sku.selections.find((sel) => sel.axisCode === sizeAxis.axisCode)?.valueId;
        const sizeValue = sizeSel ? sizeAxis.values.find((v) => v.valueId === sizeSel) : undefined;
        if (!sizeValue) {
          mismatches.push(`variant-value:${sizeAxis.axisCode}:${sizeSel || "missing"}`);
          continue;
        }
        saleAttributeList.push(buildSaleAttributeObject(sizeAxis, sizeValue));
      }
      skuList.push({
        sku_code: "",
        supplier_sku: sku.storeSku,
        mall_state: 1,
        stop_purchase: 1,
        sale_attribute_list: saleAttributeList,
        cost_info: {
          cost_price: sku.priceAmount.toFixed(2),
          currency: sku.currency,
        },
        weight: weightGrams,
        length,
        width,
        height,
        stock_info_list: [
          {
            inventory_num: Math.max(0, Math.trunc(sku.inventory)),
            ...(input.warehouseCode ? { supplier_warehouse_id: input.warehouseCode } : {}),
          },
        ],
      });
    }

    skcList.push({
      skc_name: "",
      supplier_code: productCode,
      shelf_way: "1",
      sale_attribute: buildSaleAttributeObject(colorAxis, colorValue),
      image_info: { image_info_list: imageInfoList },
      sku_list: skuList,
    });
  }

  if (mismatches.length) {
    return { mismatches: [...new Set(mismatches)] };
  }

  const numericCategoryId = finiteNumber(input.categoryId);
  return {
    mismatches: [],
    payload: {
      category_id: numericCategoryId !== undefined ? numericCategoryId : input.categoryId,
      product_type_id: input.productTypeId,
      brand_code: brandCode,
      supplier_code: productCode,
      multi_language_name_list: [{ language: "en", name: title }],
      multi_language_desc_list: [{ language: "en", name: description }],
      site_list: [{ main_site: "shein", sub_site_list: ["shein-us"] }],
      product_attribute_list: productAttributeList,
      skc_list: skcList,
    },
  };
}

function cn46SkuGroups(
  plan: Cn46BackfillPlan,
  info: Record<string, unknown>,
  warehouses: SheinOpenApiWarehouse[],
  currency: string | undefined,
  attributes: unknown,
) {
  if (!currency || !Array.isArray(attributes) || !Array.isArray(info.skcInfoList)) return null;
  const changes = [];
  for (const color of plan.colors) {
    const wh = warehouses.filter((item) => item.warehouseName === color.warehouse.name);
    const skcs = info.skcInfoList.map(asRecord).filter((item) => item.skcName === color.skc);
    const skus = skcs[0]?.skuInfoList;
    if (wh.length !== 1 || skcs.length !== 1 || !Array.isArray(skus) || !skus.length) return null;
    const sizes = skus
      .map(asRecord)
      .map((sku) =>
        Array.isArray(sku.saleAttributeList) && sku.saleAttributeList.length === 1
          ? asRecord(sku.saleAttributeList[0])
          : {},
      );
    const id = Number(sizes[0]?.attributeId);
    if (!Number.isSafeInteger(id) || id <= 0 || sizes.some((attr) => Number(attr.attributeId) !== id)) return null;
    const axes = attributes
      .map(asRecord)
      .filter((axis) => Number(axis.attribute_id) === id && Number(axis.attribute_type) === 1);
    const options = axes[0]?.attribute_value_info_list;
    if (axes.length !== 1 || !Array.isArray(options)) return null;
    const matches = options
      .map(asRecord)
      .filter((option) => clean(option.attribute_value).toUpperCase() === "CN46");
    const value = Number(matches[0]?.attribute_value_id);
    if (
      matches.length !== 1
      || !Number.isSafeInteger(value)
      || value <= 0
      || sizes.some((attr) => Number(attr.attributeValueId) === value)
    ) {
      return null;
    }
    const { length, width, height } = color.package.dimensionsCm;
    changes.push({
      skc_name: color.skc,
      sku_list: [
        {
          sale_attribute_list: [{ attribute_id: id, attribute_value_id: value }],
          cost_info: { cost_price: color.price, currency },
          mall_state: 1,
          weight: color.package.weightGrams,
          length: String(length),
          width: String(width),
          height: String(height),
          stock_info_list: [
            { supplier_warehouse_id: wh[0]!.warehouseCode, inventory_num: color.warehouse.inventory },
          ],
        },
      ],
    });
  }
  return changes;
}

export function createOpenApiProductsOps(
  transport: OpenApiTransport,
  mediaOps: ReturnType<typeof createOpenApiMediaOps>,
  options: { mediaBatchSize?: number; partialEdit: (credentials: SheinOpenApiStoreCredentials, spu: string, groups: Array<{ skc_name: string }>) => Promise<"submitted" | "not_applied" | "unknown"> },
) {
  const categoryTreeCache = new Map<
    string,
    { expiresAt: number; catalog: StoreCategoryCatalog; byId: Map<string, FlattenedCategoryNode> }
  >();
  const attributeTemplateCache = new Map<
    string,
    { expiresAt: number; optionsByAttrId: Map<number, Set<string>> }
  >();
  const stagedPublications = new Map<string, StagedOpenApiPublication>();

  type Scan = { id: string; docs?: SheinDocumentStateItem[] };
  const scans = new Map<string, Scan>();

  async function listWarehouses(credentials: SheinOpenApiStoreCredentials): Promise<SheinOpenApiWarehouse[]> {
    const info = await transport.getBusinessApi<{ list?: unknown[] }>(
      credentials,
      "/open-api/msc/warehouse/list",
    );
    const rows = Array.isArray(info?.list) ? info.list : [];
    return rows.flatMap((entry) => {
      const row = asRecord(entry);
      const warehouseCode = clean(row.warehouseCode);
      const warehouseName = clean(row.warehouseName);
      if (!warehouseCode || !warehouseName) return [];
      const saleCountryList = Array.isArray(row.saleCountryList)
        ? row.saleCountryList.map(clean).filter(Boolean)
        : [];
      const warehouseType = finiteNumber(row.warehouseType);
      return [
        {
          warehouseCode,
          warehouseName,
          saleCountryList,
          ...(warehouseType !== undefined ? { warehouseType } : {}),
        },
      ];
    });
  }

  async function loadCategoryTree(credentials: SheinOpenApiStoreCredentials, forceRefresh = false) {
    const cached = categoryTreeCache.get(credentials.openKeyId);
    if (!forceRefresh && cached && cached.expiresAt > transport.now()) {
      return cached;
    }
    let info: { data?: unknown[] } | undefined;
    for (let retry = 0; ; retry++) {
      try {
        info = await transport.postBusinessApi<{ data?: unknown[] }>(
          credentials,
          "/open-api/goods/query-category-tree",
          {},
          { language: "zh-cn" },
        );
        break;
      } catch (error) {
        const status = error instanceof StoreRequestError ? Number(error.details.status) : 0;
        const transient =
          error instanceof StoreRequestError
          && (error.code === "shein_openapi_network_error" || status === 408 || status === 429 || status >= 500);
        if (!transient || retry >= 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, retry === 0 ? 500 : 1_500));
      }
    }
    const { catalog, byId } = flattenSheinCategoryTree(info?.data);
    if (!catalog.categories.length) {
      throw new StoreRequestError(
        "platform_category_catalog_unrecognized",
        "SHEIN OpenAPI returned an empty category tree.",
        409,
      );
    }
    const entry = {
      expiresAt: transport.now() + 10 * 60 * 1_000,
      catalog,
      byId,
    };
    categoryTreeCache.set(credentials.openKeyId, entry);
    return entry;
  }

  async function loadAttributeOptionMap(
    credentials: SheinOpenApiStoreCredentials,
    productTypeId: number,
  ): Promise<Map<number, Set<string>> | undefined> {
    const cacheKey = `${credentials.openKeyId}:${productTypeId}`;
    const cached = attributeTemplateCache.get(cacheKey);
    if (cached && cached.expiresAt > transport.now()) {
      return cached.optionsByAttrId;
    }
    const info = await transport.postBusinessApi<{ data?: unknown[] }>(
      credentials,
      "/open-api/goods/query-attribute-template",
      { product_type_id_list: [productTypeId] },
      { language: "zh-cn" },
    );
    const group = Array.isArray(info?.data) ? asRecord(info.data[0]) : asRecord(info?.data);
    const infos = Array.isArray(group.attribute_infos) ? group.attribute_infos.map(asRecord) : [];
    if (!infos.length) return undefined;
    const optionsByAttrId = new Map<number, Set<string>>();
    for (const item of infos) {
      const attrId = finiteNumber(item.attribute_id);
      if (attrId === undefined) continue;
      const values = Array.isArray(item.attribute_value_info_list)
        ? item.attribute_value_info_list.map(asRecord)
        : [];
      const optionIds = new Set(values.map((val) => clean(val.attribute_value_id)).filter(Boolean));
      optionsByAttrId.set(attrId, optionIds);
    }
    attributeTemplateCache.set(cacheKey, {
      expiresAt: transport.now() + 10 * 60 * 1_000,
      optionsByAttrId,
    });
    return optionsByAttrId;
  }

  async function readMaintenanceSource(
    credentials: SheinOpenApiStoreCredentials,
    input: { spu: string; itemCode: string },
  ) {
    const [spuInfo, warehouses] = await Promise.all([
      transport.postBusinessApi<Record<string, unknown>>(
        credentials,
        "/open-api/goods/spu-info",
        { spuName: input.spu, languageList: ["zh-cn", "en"] },
        { language: "zh-cn" },
      ),
      listWarehouses(credentials).catch(() => [] as SheinOpenApiWarehouse[]),
    ]);
    const skuCodes = collectSpuSkuCodes(spuInfo);
    const stockBySku = new Map<string, Array<{ warehouseCode: string; inventory: number }>>();
    for (let offset = 0; offset < skuCodes.length; offset += 50) {
      const chunk = skuCodes.slice(offset, offset + 50);
      const stockInfo = await transport
        .postBusinessApi<unknown>(credentials, "/open-api/stock/stock-query", {
          warehouseType: 2,
          skuCodeList: chunk,
        })
        .catch(() => []);
      collectStockBySku(stockInfo, stockBySku);
    }
    const snapshot = mapSheinSpuInfoToSnapshot(spuInfo, {
      spu: input.spu,
      itemCode: input.itemCode,
      warehouses,
      stockBySku,
    });
    return { snapshot, spuInfo, warehouses };
  }

  async function queryPublishFillInStandard(
    credentials: SheinOpenApiStoreCredentials,
    input: { categoryId?: string | number; spuName?: string } = {},
  ): Promise<SheinPublishFillInStandard> {
    const body: Record<string, unknown> = {};
    if (input.categoryId !== undefined && clean(input.categoryId)) {
      const numeric = finiteNumber(input.categoryId);
      body.category_id = numeric !== undefined ? numeric : clean(input.categoryId);
    }
    if (input.spuName && clean(input.spuName)) {
      body.spu_name = clean(input.spuName);
    }
    const info = await transport.postBusinessApi<Record<string, unknown>>(
      credentials,
      "/open-api/goods/query-publish-fill-in-standard",
      body,
      { language: "zh-cn" },
    );
    const raw = asRecord(info);
    const rawStandards = Array.isArray(raw.fill_in_standard_list)
      ? raw.fill_in_standard_list
      : Array.isArray(raw.fillInStandardList)
        ? raw.fillInStandardList
        : [];
    const fillInStandardList = rawStandards.map(asRecord).flatMap((item) => {
      const fieldKey = clean(item.field_key ?? item.fieldKey);
      if (!fieldKey) return [];
      return [
        {
          fieldKey,
          ...(typeof item.show === "boolean" ? { show: item.show } : {}),
          ...(typeof item.required === "boolean" ? { required: item.required } : {}),
        },
      ];
    });
    const rawPics = Array.isArray(raw.picture_config_list)
      ? raw.picture_config_list
      : Array.isArray(raw.pictureConfigList)
        ? raw.pictureConfigList
        : [];
    const defaultLanguage = clean(raw.default_language ?? raw.defaultLanguage) || undefined;
    const currency = clean(raw.currency) || undefined;
    const supplierCodeInSpuDimension =
      typeof raw.supplier_code_in_spu_dimension === "boolean"
        ? raw.supplier_code_in_spu_dimension
        : typeof raw.supplierCodeInSpuDimension === "boolean"
          ? raw.supplierCodeInSpuDimension
          : undefined;
    return {
      ...(defaultLanguage ? { defaultLanguage } : {}),
      ...(currency ? { currency } : {}),
      ...(supplierCodeInSpuDimension !== undefined ? { supplierCodeInSpuDimension } : {}),
      fillInStandardList,
      pictureConfigList: rawPics.map(asRecord),
      raw,
    };
  }

  async function publishOrEdit(
    credentials: SheinOpenApiStoreCredentials,
    payload: Record<string, unknown>,
  ): Promise<SheinPublishOrEditResult> {
    const { info, msg: topMsg, traceId } = await transport.postBusinessApiEnvelope<Record<string, unknown>>(
      credentials,
      "/open-api/goods/product/publishOrEdit",
      payload,
      { language: "zh-cn" },
    );
    const raw = asRecord(info);
    const spuName = clean(raw.spu_name ?? raw.spuName);
    if (!spuName) {
      const data = asRecord(raw.data);
      const extractErrors = (value: unknown): string[] => {
        if (typeof value === "string") return clean(value) ? [clean(value)] : [];
        if (Array.isArray(value)) return value.flatMap(extractErrors);
        const entry = asRecord(value);
        if (!Object.keys(entry).length) return [];
        const text = clean(
          entry.errorMsg
          ?? entry.error_msg
          ?? entry.failedReason
          ?? entry.failed_reason
          ?? entry.fail_reason
          ?? entry.failReason
          ?? entry.message
          ?? entry.msg
          ?? entry.reason,
        );
        const skcMap = asRecord(entry.skc_error_message_map ?? entry.skcErrorMessageMap);
        const collected = [
          ...(text ? [text] : []),
          ...extractErrors(entry.messages),
          ...Object.values(skcMap).flatMap(extractErrors),
        ];
        const prefix = clean(entry.form_name ?? entry.formName);
        if (!prefix) return collected;
        return collected.map((item) => (item.startsWith(`${prefix}:`) ? item : `${prefix}: ${item}`));
      };
      const cleanedTopMsg = clean(topMsg);
      const details = [
        ...new Set([
          ...extractErrors(raw.errorList ?? raw.error_list),
          ...extractErrors(raw.pre_valid_result ?? raw.preValidResult),
          ...extractErrors(raw.field_valid_result ?? raw.fieldValidResult),
          ...extractErrors(raw.errors),
          ...extractErrors(raw.errorMsg ?? raw.error_msg ?? raw.failedReason ?? raw.failed_reason),
          ...extractErrors(raw.fail_reason ?? raw.failReason ?? raw.message ?? raw.msg ?? raw.reason),
          ...extractErrors(data.errorList ?? data.error_list),
          ...extractErrors(data.pre_valid_result ?? data.preValidResult),
          ...extractErrors(data.field_valid_result ?? data.fieldValidResult),
          ...extractErrors(data.errors),
          ...extractErrors(data.errorMsg ?? data.error_msg ?? data.failedReason ?? data.failed_reason),
          ...extractErrors(data.fail_reason ?? data.failReason ?? data.message ?? data.msg ?? data.reason),
          ...(cleanedTopMsg && !/^(ok|success)$/i.test(cleanedTopMsg) ? [cleanedTopMsg] : []),
        ]),
      ];
      const hasBusinessErrors = details.length > 0;
      if (!hasBusinessErrors) {
        const sanitizeForDiagnostics = (value: unknown, depth = 0): unknown => {
          if (value === null || value === undefined || typeof value !== "object") return value;
          if (depth >= 5) return Array.isArray(value) ? `[Array(${value.length})]` : "[Object]";
          if (Array.isArray(value)) return value.slice(0, 5).map((item) => sanitizeForDiagnostics(item, depth + 1));
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (/secret|token|key|password|auth/i.test(k)) continue;
            out[k] = sanitizeForDiagnostics(v, depth + 1);
          }
          return out;
        };
        const tracePart = /^[a-zA-Z0-9_-]{1,128}$/.test(traceId) ? `traceId=${traceId}` : "";
        const infoType = info === null ? "null" : Array.isArray(info) ? "array" : typeof info;
        const snippet =
          info !== null && info !== undefined
            ? `info=${JSON.stringify(sanitizeForDiagnostics(info)).slice(0, 400)}`
            : "";
        details.push(...[tracePart, `infoType=${infoType}`, snippet].filter(Boolean));
      }
      throw new StoreRequestError(
        hasBusinessErrors ? "shein_openapi_rejected" : "shein_openapi_invalid_response",
        details.length
          ? `SHEIN publishOrEdit response is missing spu_name. (${details.join("; ")})`
          : "SHEIN publishOrEdit response is missing spu_name.",
        409,
      );
    }
    const version = clean(raw.version) || undefined;
    const rawSkcs = Array.isArray(raw.skc_list ?? raw.skcList)
      ? ((raw.skc_list ?? raw.skcList) as unknown[])
      : [];
    const skcList = rawSkcs.map(asRecord).map((skc) => {
      const rawSkus = Array.isArray(skc.sku_list ?? skc.skuList)
        ? ((skc.sku_list ?? skc.skuList) as unknown[])
        : [];
      return {
        skcName: clean(skc.skc_name ?? skc.skcName),
        skuList: rawSkus.map(asRecord).map((sku) => ({
          skuCode: clean(sku.sku_code ?? sku.skuCode),
          supplierSku: clean(sku.supplier_sku ?? sku.supplierSku),
        })),
      };
    });
    return {
      spuName,
      ...(version ? { version } : {}),
      skcList,
      raw,
    };
  }

  async function executeStagedSubmission(
    credentials: SheinOpenApiStoreCredentials,
    staged: StagedOpenApiPublication,
  ): Promise<PlatformPublicationObservation> {
    const { byId } = await loadCategoryTree(credentials, false);
    const node = byId.get(staged.categoryId);
    if (!node || node.productTypeId === undefined) {
      return {
        state: "result_unknown",
        reason: `Category ${staged.categoryId} was not found in SHEIN OpenAPI category tree or has no product_type_id.`,
      };
    }
    const [warehouses, attributeOptionsById] = await Promise.all([
      listWarehouses(credentials).catch(() => [] as SheinOpenApiWarehouse[]),
      loadAttributeOptionMap(credentials, node.productTypeId).catch(() => undefined),
    ]);
    const defaults = asRecord(asRecord(staged.content).defaults);
    const desiredWarehouse = clean(defaults.warehouse) || "零界限-美东JFK";
    const matches = warehouses.filter(
      (wh) => wh.warehouseCode === desiredWarehouse || wh.warehouseName === desiredWarehouse,
    );
    if (matches.length !== 1) {
      return { state: "result_unknown", reason: "无法唯一确认目标仓库，未提交商品。" };
    }
    const built = buildSheinPublishPayload({
      categoryId: staged.categoryId,
      productTypeId: node.productTypeId,
      content: staged.content,
      uploadedUrls: staged.uploadedUrls,
      warehouseCode: matches[0]!.warehouseCode,
      ...(attributeOptionsById ? { attributeOptionsById } : {}),
      ...(staged.productCode ? { productCodeFallback: staged.productCode } : {}),
    });
    if (built.mismatches.length || !built.payload) {
      return {
        state: "result_unknown",
        reason: `SHEIN publish payload is incomplete: ${built.mismatches.join(", ")}`,
      };
    }
    if (stagedPublications.get(staged.attemptId) !== staged) {
      return { state: "result_unknown", reason: "该提交已发出或准备状态已失效，请同步平台状态。" };
    }
    stagedPublications.delete(staged.attemptId);
    const published = await publishOrEdit(credentials, built.payload);
    const skcNames = [...new Set(published.skcList.map((s) => s.skcName).filter(Boolean))];
    return {
      state: "platform_processing",
      platformProductId: published.spuName,
      ...(skcNames.length > 0 ? { skcNames } : {}),
    };
  }

  async function findSpuByProductHints(
    credentials: SheinOpenApiStoreCredentials,
    input: { storeSkus: string[]; title: string },
    hintOptions: { budgetMs?: number } = {},
  ): Promise<string> {
    const skuSet = new Set(input.storeSkus.map(clean).filter(Boolean));
    const normalizedTitle = clean(input.title).toLowerCase();
    const pageSize = 10;
    const deadline = transport.now() + (hintOptions.budgetMs ?? 45_000);
    for (let pageNum = 1; pageNum <= 10; pageNum += 1) {
      if (pageNum > 1 && transport.now() >= deadline) break;
      let info: { data?: unknown[] };
      try {
        info = await transport.postBusinessApi<{ data?: unknown[] }>(
          credentials,
          "/open-api/goods/searchProduct",
          { pageNum, pageSize },
        );
      } catch (error) {
        if (
          error instanceof StoreRequestError
          && error.code === "shein_openapi_network_error"
          && /aborted|timeout/i.test(error.message)
        ) {
          break;
        }
        throw error;
      }
      const rows = Array.isArray(info?.data) ? info.data : [];
      for (const raw of rows) {
        const row = asRecord(raw);
        const spu = clean(row.spuName ?? row.spu_name);
        if (!spu) continue;
        const supplierCode = clean(row.supplierCode ?? row.supplier_code);
        const skcList = Array.isArray(row.skcList) ? row.skcList.map(asRecord) : [];
        const rowCodes = new Set<string>([
          ...(supplierCode ? [supplierCode] : []),
          ...skcList.map((skc) => clean(skc.supplierCode ?? skc.supplier_code)).filter(Boolean),
          ...skcList.flatMap((skc) => {
            const skus = Array.isArray(skc.skuList) ? skc.skuList.map(asRecord) : [];
            return skus.map((sku) => clean(sku.supplierSku ?? sku.supplier_sku)).filter(Boolean);
          }),
        ]);
        const skuHit = [...skuSet].some(
          (sku) => rowCodes.has(sku) || [...rowCodes].some((code) => code && (sku.startsWith(`${code}-`) || sku === code)),
        );
        if (skuHit) return spu;
        if (normalizedTitle) {
          const title = pickLocalizedText(
            skcList.flatMap((skc) => (Array.isArray(skc.skcTitle) ? skc.skcTitle : [])),
            ["title", "productName"],
            ["en", "zh-cn"],
          ).toLowerCase();
          if (title && title === normalizedTitle) return spu;
        }
      }
      if (rows.length < pageSize) break;
    }
    return "";
  }

  function scanFor(credentials: SheinOpenApiStoreCredentials, id: string) {
    const previous = scans.get(credentials.openKeyId);
    if (previous?.id === id) return previous;
    const scan: Scan = { id };
    scans.set(credentials.openKeyId, scan);
    return scan;
  }

  return {
    queryStoreInfo: async (credentials: SheinOpenApiStoreCredentials) => {
      const info = await transport.postBusinessApi<Record<string, unknown>>(
        credentials,
        "/open-api/openapi-business-backend/query-store-info",
        {},
      );
      return info ?? {};
    },
    queryPublishQuota: async (
      credentials: SheinOpenApiStoreCredentials,
      input?: { brandCode?: string },
    ): Promise<SheinPublishQuota> => {
      const brandCode = clean(input?.brandCode);
      const info = await transport.postBusinessApi<Record<string, unknown>>(
        credentials,
        "/open-api/goods-publish-quotas/detail",
        brandCode ? { brand_code: brandCode } : {},
      );
      return {
        isControlled: Boolean(info?.isControlled),
        totalQuota: finiteNumber(info?.totalQuota) ?? null,
        availableQuota: finiteNumber(info?.availableQuota) ?? null,
        usedCount: finiteNumber(info?.usedCount) ?? null,
      };
    },
    listWarehouses,
    readCategories: async (credentials: SheinOpenApiStoreCredentials) => {
      const { catalog } = await loadCategoryTree(credentials, true);
      return catalog;
    },
    suggestCategories: async (
      credentials: SheinOpenApiStoreCredentials,
      input: { url?: string; imagePath?: string; imageBase64?: string; imageFileName?: string; productInfo?: string },
    ) => {
      const productInfo = sanitizeSheinProductInfo(input.productInfo);
      let imageUrl = clean(input.url);
      if (imageUrl && !/^https?:\/\//i.test(imageUrl)) {
        imageUrl = "";
      }
      const imageBase64 = clean(input.imageBase64);
      const imagePath = clean(input.imagePath);
      if (!imageUrl && (imageBase64 || imagePath)) {
        try {
          const uploaded = await mediaOps.uploadPic(credentials, {
            ...(imagePath ? { filePath: imagePath } : {}),
            ...(imageBase64 ? { fileBuffer: Buffer.from(imageBase64, "base64") } : {}),
            ...(clean(input.imageFileName) ? { fileName: clean(input.imageFileName) } : {}),
            imageType: 1,
          });
          imageUrl = uploaded.imageUrl;
        } catch (error) {
          if (!productInfo) throw error;
        }
      }
      if (!imageUrl && !productInfo) {
        throw new StoreRequestError(
          "invalid_request",
          "Provide url, imagePath, or productInfo for SHEIN category suggestion.",
          400,
        );
      }
      const body: Record<string, unknown> = {
        ...(imageUrl ? { url: imageUrl } : {}),
        ...(productInfo ? { productInfo } : {}),
      };
      const info = await transport.postBusinessApi<{ data?: unknown[] }>(
        credentials,
        "/open-api/goods/image-category-suggestion",
        body,
        { language: "zh-cn" },
      );
      return parseSheinCategorySuggestionRows(info?.data);
    },
    readRules: async (
      credentials: SheinOpenApiStoreCredentials,
      input: { categoryId: string; scope?: "publication" | "catalog"; categoryLabel?: string },
    ) => {
      const categoryId = clean(input.categoryId);
      const scope = input.scope ?? "publication";
      const { byId } = await loadCategoryTree(credentials, false);
      const node = byId.get(categoryId);
      if (!node || node.productTypeId === undefined) {
        throw new StoreRequestError(
          "platform_rules_unrecognized",
          `Category ${categoryId} was not found in the SHEIN OpenAPI category tree or has no product_type_id.`,
          409,
        );
      }
      const resolvedLabel =
        input.categoryLabel?.trim() || node.path.map((segment) => segment.label).join(" > ") || node.label;
      if (scope === "publication" && !isSupportedPublicationCategory(categoryId, resolvedLabel)) {
        throw new StoreRequestError(
          "unsupported_publication_scope",
          "SHEIN US publication currently supports women shoes and women apparel only.",
          409,
        );
      }
      const templateInfo = await transport.postBusinessApi<{ data?: unknown[] }>(
        credentials,
        "/open-api/goods/query-attribute-template",
        { product_type_id_list: [node.productTypeId] },
        { language: "zh-cn" },
      );
      const rules = mapSheinAttributeTemplateToRuleSet(templateInfo?.data, {
        categoryId,
        categoryLabel: resolvedLabel,
        path: node.path,
        scope,
      });
      if (!rules.fields.length) {
        throw new StoreRequestError(
          "platform_rules_unrecognized",
          `SHEIN OpenAPI returned no attribute fields for category ${categoryId} (product_type_id=${node.productTypeId}).`,
          409,
        );
      }
      return rules;
    },
    listOnlineProducts: async (credentials: SheinOpenApiStoreCredentials): Promise<OnlineProductList> => {
      const bySpu = new Map<string, OnlineProductSummary>();
      let expectedCount: number | undefined;
      const pageSize = 10;
      for (let pageNum = 1; pageNum <= 1000; pageNum += 1) {
        const info = await transport.postBusinessApi<{
          meta?: { count?: number };
          data?: unknown[];
        }>(credentials, "/open-api/goods/searchProduct", {
          pageNum,
          pageSize,
          skcShelfStatus: 1,
        });
        const count = Number(info?.meta?.count);
        if (Number.isFinite(count) && count >= 0) expectedCount = count;
        const rows = Array.isArray(info?.data) ? info.data : [];
        for (const item of mapSheinSearchProductRows(rows)) {
          bySpu.set(item.spu, item);
        }
        if (expectedCount !== undefined && bySpu.size >= expectedCount) break;
        if (rows.length < pageSize) break;
      }
      const items = [...bySpu.values()];
      return {
        expectedCount: expectedCount ?? items.length,
        scannedAt: new Date(transport.now()).toISOString(),
        items,
      };
    },
    readOnlineProduct: async (credentials: SheinOpenApiStoreCredentials, input: { spu: string; itemCode: string }) =>
      (await readMaintenanceSource(credentials, input)).snapshot,
    readOnlineProductCatalog: async (credentials: SheinOpenApiStoreCredentials, storeCode?: string) => {
      const listRes = await (async (): Promise<OnlineProductList> => {
        const bySpu = new Map<string, OnlineProductSummary>();
        let expectedCount: number | undefined;
        const pageSize = 10;
        for (let pageNum = 1; pageNum <= 1000; pageNum += 1) {
          const info = await transport.postBusinessApi<{
            meta?: { count?: number };
            data?: unknown[];
          }>(credentials, "/open-api/goods/searchProduct", {
            pageNum,
            pageSize,
            skcShelfStatus: 1,
          });
          const count = Number(info?.meta?.count);
          if (Number.isFinite(count) && count >= 0) expectedCount = count;
          const rows = Array.isArray(info?.data) ? info.data : [];
          for (const item of mapSheinSearchProductRows(rows)) {
            bySpu.set(item.spu, item);
          }
          if (expectedCount !== undefined && bySpu.size >= expectedCount) break;
          if (rows.length < pageSize) break;
        }
        const items = [...bySpu.values()];
        return {
          expectedCount: expectedCount ?? items.length,
          scannedAt: new Date(transport.now()).toISOString(),
          items,
        };
      })();

      const spuDetails: Array<{ summary: OnlineProductSummary; spuInfo: Record<string, unknown> }> = [];
      let failedSpuCount = 0;
      const concurrency = 5;
      let cursor = 0;
      const workers = Array.from(
        { length: Math.min(concurrency, listRes.items.length) },
        async () => {
          while (cursor < listRes.items.length) {
            const index = cursor;
            cursor += 1;
            const summary = listRes.items[index]!;
            try {
              const spuInfo = await transport.postBusinessApi<Record<string, unknown>>(
                credentials,
                "/open-api/goods/spu-info",
                { spuName: summary.spu, languageList: ["zh-cn", "en"] },
                { language: "zh-cn" },
              );
              spuDetails.push({ summary, spuInfo });
            } catch (error) {
              failedSpuCount += 1;
              const safeIdentifier = (value: string | undefined) =>
                value && /^[a-z\d_-]{1,80}$/i.test(value)
                  && ![credentials.openKeyId, credentials.secretKey].some((secret) => secret && value.includes(secret))
                  ? value
                  : null;
              console.warn(JSON.stringify({
                event: "shein_catalog_spu_info_failed",
                storeCode: safeIdentifier(storeCode),
                spuName: safeIdentifier(summary.spu),
                ...describeSpuInfoFailure(error),
              }));
            }
          }
        },
      );
      await Promise.all(workers);

      const allSkuCodes = new Set<string>();
      for (const detail of spuDetails) {
        for (const skuCode of collectSpuSkuCodes(detail.spuInfo)) {
          allSkuCodes.add(skuCode);
        }
      }
      const skuCodeList = [...allSkuCodes];
      const stockBySku = new Map<string, Array<{ warehouseCode: string; inventory: number }>>();
      for (let offset = 0; offset < skuCodeList.length; offset += 50) {
        const chunk = skuCodeList.slice(offset, offset + 50);
        const viInfo = await transport
          .postBusinessApi<unknown>(credentials, "/open-api/stock/stock-query", {
            invType: "VI",
            skuCodeList: chunk,
          })
          .catch(() => null);
        const beforeSize = stockBySku.size;
        if (viInfo !== null) {
          collectStockBySku(viInfo, stockBySku);
        }
        if (stockBySku.size === beforeSize) {
          const fallbackInfo = await transport
            .postBusinessApi<unknown>(credentials, "/open-api/stock/stock-query", {
              warehouseType: 2,
              skuCodeList: chunk,
            })
            .catch(() => []);
          collectStockBySku(fallbackInfo, stockBySku);
        }
      }

      const items: OnlineCatalogSkc[] = [];
      for (const detail of spuDetails) {
        const skcs = mapSheinSpuInfoToCatalogSkcs(detail.spuInfo, {
          spu: detail.summary.spu,
          itemCode: detail.summary.itemCode,
          ...(detail.summary.title ? { title: detail.summary.title } : {}),
          stockBySku,
        });
        for (const skc of skcs) {
          if (skc.shelfStatus === "online") {
            items.push(skc);
          }
        }
      }

      return {
        scannedAt: new Date(transport.now()).toISOString(),
        expectedSpuCount: listRes.expectedCount,
        scannedSpuCount: spuDetails.length,
        failedSpuCount,
        items,
      };
    },
    readOnlineSkcSnapshots: async (credentials: SheinOpenApiStoreCredentials): Promise<OnlineSkcSnapshotList> => {
      const listRes = await (async (): Promise<OnlineProductList> => {
        const bySpu = new Map<string, OnlineProductSummary>();
        let expectedCount: number | undefined;
        const pageSize = 10;
        for (let pageNum = 1; pageNum <= 1000; pageNum += 1) {
          const info = await transport.postBusinessApi<{
            meta?: { count?: number };
            data?: unknown[];
          }>(credentials, "/open-api/goods/searchProduct", {
            pageNum,
            pageSize,
            skcShelfStatus: 1,
          });
          const count = Number(info?.meta?.count);
          if (Number.isFinite(count) && count >= 0) expectedCount = count;
          const rows = Array.isArray(info?.data) ? info.data : [];
          for (const item of mapSheinSearchProductRows(rows)) {
            bySpu.set(item.spu, item);
          }
          if (expectedCount !== undefined && bySpu.size >= expectedCount) break;
          if (rows.length < pageSize) break;
        }
        const items = [...bySpu.values()];
        return {
          expectedCount: expectedCount ?? items.length,
          scannedAt: new Date(transport.now()).toISOString(),
          items,
        };
      })();

      const spuDetails: Array<{ summary: OnlineProductSummary; spuInfo: Record<string, unknown> }> = [];
      let failedSpuCount = 0;
      const concurrency = 5;
      let cursor = 0;
      const workers = Array.from(
        { length: Math.min(concurrency, listRes.items.length) },
        async () => {
          while (cursor < listRes.items.length) {
            const index = cursor;
            cursor += 1;
            const summary = listRes.items[index]!;
            try {
              const spuInfo = await transport.postBusinessApi<Record<string, unknown>>(
                credentials,
                "/open-api/goods/spu-info",
                { spuName: summary.spu, languageList: ["zh-cn", "en"] },
                { language: "zh-cn" },
              );
              spuDetails.push({ summary, spuInfo });
            } catch {
              failedSpuCount += 1;
            }
          }
        },
      );
      await Promise.all(workers);

      const allSkuCodes = new Set<string>();
      for (const detail of spuDetails) {
        for (const skuCode of collectSpuSkuCodes(detail.spuInfo)) {
          allSkuCodes.add(skuCode);
        }
      }
      const skuCodeList = [...allSkuCodes];
      const stockBySku = new Map<string, Array<{ warehouseCode: string; inventory: number }>>();
      for (let offset = 0; offset < skuCodeList.length; offset += 50) {
        const chunk = skuCodeList.slice(offset, offset + 50);
        const viInfo = await transport
          .postBusinessApi<unknown>(credentials, "/open-api/stock/stock-query", {
            invType: "VI",
            skuCodeList: chunk,
          })
          .catch(() => null);
        const beforeSize = stockBySku.size;
        if (viInfo !== null) {
          collectStockBySku(viInfo, stockBySku);
        }
        if (stockBySku.size === beforeSize) {
          const fallbackInfo = await transport
            .postBusinessApi<unknown>(credentials, "/open-api/stock/stock-query", {
              warehouseType: 2,
              skuCodeList: chunk,
            })
            .catch(() => []);
          collectStockBySku(fallbackInfo, stockBySku);
        }
      }

      const items: OnlineSkcPricingSnapshot[] = [];
      for (const detail of spuDetails) {
        const skcs = mapSheinSpuInfoToCatalogSkcs(detail.spuInfo, {
          spu: detail.summary.spu,
          itemCode: detail.summary.itemCode,
          ...(detail.summary.title ? { title: detail.summary.title } : {}),
          stockBySku,
        });
        for (const skc of skcs) {
          if (skc.shelfStatus === "online") {
            const pricing = extractSkcMainAndPpPricing(skc.skus);
            items.push({
              ...skc,
              mainPriceUsd: pricing.mainPriceUsd,
              ppPriceUsd: pricing.ppPriceUsd,
              mainInventory: pricing.mainInventory,
              ppInventory: pricing.ppInventory,
              regularSizePricesUsd: pricing.regularSizePricesUsd,
            });
          }
        }
      }

      return {
        scannedAt: new Date(transport.now()).toISOString(),
        expectedSpuCount: listRes.expectedCount,
        scannedSpuCount: spuDetails.length,
        failedSpuCount,
        items,
      };
    },
    submitCn46Backfill: async (
      credentials: SheinOpenApiStoreCredentials,
      plan: Cn46BackfillPlan,
    ): Promise<MaintenanceSubmissionResult> => {
      const { snapshot, spuInfo, warehouses } = await readMaintenanceSource(credentials, plan);
      const mismatches = maintenanceSourceMismatches(snapshot, plan);
      if (mismatches.length) return { state: "failed", reason: mismatches.join("、") };
      const productType = Number(spuInfo.productTypeId);
      if (
        !Number.isSafeInteger(productType)
        || productType <= 0
        || spuInfo.onWayDocument === true
        || new Set(plan.colors.map((color) => color.skc)).size !== plan.colors.length
      ) {
        return { state: "failed", reason: "无法确认商品类型、审核状态或 SKC。" };
      }
      const [standard, template] = await Promise.all([
        queryPublishFillInStandard(credentials, { spuName: plan.spu }),
        transport.postBusinessApi<{ data: unknown[] }>(
          credentials,
          "/open-api/goods/query-attribute-template",
          { product_type_id_list: [productType] },
          { language: "zh-cn" },
        ),
      ]);
      const groups = cn46SkuGroups(
        plan,
        spuInfo,
        warehouses,
        standard.currency,
        asRecord(template?.data?.[0]).attribute_infos,
      );
      if (!groups) return { state: "failed", reason: "无法唯一确认 CN46 尺码、供货币种或库存仓，未提交。" };
      const outcome = await options.partialEdit(credentials, plan.spu, groups);
      if (outcome === "submitted") return { state: "reviewing", reason: "SHEIN 已接收 CN46 新增申请，等待审核。" };
      if (outcome === "unknown") return { state: "result_unknown", reason: "未确认 CN46 编辑回执，请只读复核。" };
      return { state: "failed", reason: "未确认原 SKC 已通过审核，未提交。" };
    },
    queryDocumentState: async (
      credentials: SheinOpenApiStoreCredentials,
      spuList: Array<string | { spuName: string; version?: string }>,
    ) => {
      const normalized = spuList
        .map((entry) =>
          typeof entry === "string"
            ? { spuName: clean(entry) }
            : { spuName: clean(entry.spuName), ...(entry.version ? { version: clean(entry.version) } : {}) },
        )
        .filter((entry) => Boolean(entry.spuName));
      if (!normalized.length) return [];
      const results: SheinDocumentStateItem[] = [];
      for (let offset = 0; offset < normalized.length; offset += 10) {
        const chunk = normalized.slice(offset, offset + 10);
        const info = await transport.postBusinessApi<{ data?: unknown[] }>(
          credentials,
          "/open-api/goods/query-document-state",
          { spuList: chunk },
          { language: "zh-cn" },
        );
        results.push(...parseSheinDocumentStateRows(info?.data));
      }
      return results;
    },
    syncPublicationStatus: async (
      credentials: SheinOpenApiStoreCredentials,
      input: { platformProductId?: string; storeSkus: string[]; title: string; submittedAt?: string },
    ): Promise<PlatformPublicationObservation> => {
      let spu = clean(input.platformProductId);
      if (!spu) {
        spu = await findSpuByProductHints(credentials, {
          storeSkus: input.storeSkus,
          title: input.title,
        });
      }
      if (!spu) {
        return { state: "not_found" };
      }
      const docStates = await transport
        .postBusinessApi<{ data?: unknown[] }>(
          credentials,
          "/open-api/goods/query-document-state",
          { spuList: [{ spuName: spu }] },
          { language: "zh-cn" },
        )
        .then((info) => parseSheinDocumentStateRows(info?.data))
        .catch(() => [] as SheinDocumentStateItem[]);
      const matched = docStates.find((item) => item.spuName === spu);
      if (matched && matched.skcList.length > 0) {
        return mapSheinDocumentStateToObservation(matched);
      }
      try {
        const spuInfo = await transport.postBusinessApi<Record<string, unknown>>(
          credentials,
          "/open-api/goods/spu-info",
          { spuName: spu, languageList: ["zh-cn", "en"] },
          { language: "zh-cn" },
        );
        const skcList = Array.isArray(spuInfo?.skcInfoList) ? spuInfo.skcInfoList.map(asRecord) : [];
        const anyOnline = skcList.some((skc) => {
          const shelfList = Array.isArray(skc.shelfStatusInfoList) ? skc.shelfStatusInfoList.map(asRecord) : [];
          return shelfList.some((entry) => Number(entry.shelfStatus) === 1);
        });
        return {
          state: anyOnline ? "published" : "platform_processing",
          platformProductId: spu,
        };
      } catch {
        return {
          state: "not_found",
          ...(input.platformProductId ? { platformProductId: spu } : {}),
        };
      }
    },
    queryPublishFillInStandard,
    publishOrEdit,
    hasStagedPublication: (attemptId: string) => stagedPublications.has(attemptId),
    runPublicationStep: async (
      credentials: SheinOpenApiStoreCredentials,
      input: SheinOpenApiPublicationStepInput,
    ): Promise<BrowserActionResult> => {
      const targetId = `openapi:${credentials.openKeyId}`;
      const externalStoreId = "openapi";
      const identity: BrowserExecutionIdentity = {
        storeId: input.storeId,
        attemptId: input.attemptId,
        step: input.step,
        externalStoreId,
        platformStoreId: input.platformStoreId,
        targetId,
        revisionId: input.revisionId,
        productCode: input.productCode,
      };
      const binding = {
        externalStoreId,
        platformStoreId: input.platformStoreId,
        targetId,
        revisionId: input.revisionId,
        productCode: input.productCode,
      };

      if (input.step === "status_sync") {
        const content = asRecord(input.content);
        const title = clean(asRecord(content.title).value);
        const storeSkus = Array.isArray(content.skus)
          ? content.skus
              .map(asRecord)
              .flatMap((sku) => (sku.enabled === true && clean(sku.storeSku) ? [clean(sku.storeSku)] : []))
          : [];
        let spu = clean(input.platformProductId);
        if (!spu) {
          spu = await findSpuByProductHints(
            credentials,
            { storeSkus, title },
            { budgetMs: Math.min(45_000, Math.max(transport.timeoutMs * 2, 20_000)) },
          );
        }
        if (!spu) {
          return { state: "not_found", verified: true, identity };
        }
        const batch = input.reviewBatch;
        const scan = batch && batch.spus.includes(spu) ? scanFor(credentials, batch.id) : undefined;
        const docStates = scan?.docs ?? [];
        if (!scan?.docs) {
          const names = scan && batch ? [...new Set(batch.spus)] : [spu];
          for (let offset = 0; offset < names.length; offset += 10) {
            const info = await transport.postBusinessApi<{ data?: unknown[] }>(
              credentials,
              "/open-api/goods/query-document-state",
              { spuList: names.slice(offset, offset + 10).map((spuName) => ({ spuName })) },
              { language: "zh-cn" },
            );
            docStates.push(...parseSheinDocumentStateRows(info?.data));
          }
          if (scan) scan.docs = docStates;
        }
        const matched = docStates.find((item) => item.spuName === spu);
        let observation: PlatformPublicationObservation;
        if (matched && matched.skcList.length > 0) {
          observation = mapSheinDocumentStateToObservation(matched);
        } else {
          try {
            const spuInfo = await transport.postBusinessApi<Record<string, unknown>>(
              credentials,
              "/open-api/goods/spu-info",
              { spuName: spu, languageList: ["zh-cn", "en"] },
              { language: "zh-cn" },
            );
            const skcList = Array.isArray(spuInfo?.skcInfoList) ? spuInfo.skcInfoList.map(asRecord) : [];
            const anyOnline = skcList.some((skc) => {
              const shelfList = Array.isArray(skc.shelfStatusInfoList) ? skc.shelfStatusInfoList.map(asRecord) : [];
              return shelfList.some((entry) => Number(entry.shelfStatus) === 1);
            });
            observation = {
              state: anyOnline ? "published" : "platform_processing",
              platformProductId: spu,
            };
          } catch {
            observation = {
              state: "not_found",
              ...(input.platformProductId ? { platformProductId: spu } : {}),
            };
          }
        }
        if (observation.state === "result_unknown") {
          return {
            state: "result_unknown",
            verified: false,
            reason: observation.reason ?? "The status result is unknown.",
            identity,
          };
        }
        return {
          state: observation.state,
          verified: true,
          ...(observation.platformProductId ? { platformProductId: observation.platformProductId } : {}),
          ...(observation.reason ? { reason: observation.reason } : {}),
          identity,
        };
      }

      let staged = stagedPublications.get(input.attemptId);
      if (!staged && input.step === "automatic_submission" && !input.mediaReceipts) {
        return {
          state: "identity_mismatch",
          verified: false,
          reason: "SHEIN API 发布准备已失效，请重新创建任务。",
          identity,
        };
      }
      if (!staged) {
        staged = {
          openKeyId: credentials.openKeyId,
          attemptId: input.attemptId,
          categoryId: input.categoryId,
          content: input.content,
          revisionId: input.revisionId,
          productCode: input.productCode,
          uploadedUrls: new Map(),
          firstListingPads: [],
          firstListingGalleries: [],
        };
        stagedPublications.set(input.attemptId, staged);
      } else {
        if (
          staged.openKeyId !== credentials.openKeyId
          || staged.revisionId !== input.revisionId
          || staged.productCode !== input.productCode
          || staged.categoryId !== input.categoryId
        ) {
          return {
            state: "identity_mismatch",
            reason: "SHEIN 店铺授权或草稿修订已变更。",
            verified: false,
            identity,
          };
        }
        staged.content = input.content;
      }

      if (input.mediaReceipts) {
        staged.uploadedUrls.clear();
        for (const task of collectPublicationMediaTasks(input.content)) {
          const key = mediaUploadKey(task);
          const url = input.mediaReceipts[receiptId(key)];
          if (url) staged.uploadedUrls.set(key, url);
        }
      }

      if (input.step === "editor_binding") {
        return { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "basic_information") {
        const mismatches = validatePublicationBasicInfo(input.content, input.productCode);
        return mismatches.length
          ? { state: "mismatch", verified: false, mismatches, identity }
          : { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "attributes") {
        const { byId } = await loadCategoryTree(credentials, false);
        const node = byId.get(input.categoryId);
        if (!node || node.productTypeId === undefined) {
          return {
            state: "mismatch",
            verified: false,
            mismatches: [`category:${input.categoryId}`],
            identity,
          };
        }
        return { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "variants") {
        const mismatches = validatePublicationVariants(input.content);
        return mismatches.length
          ? { state: "mismatch", verified: false, mismatches, identity }
          : { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "sales_package_data") {
        const mismatches = validatePublicationSkus(input.content);
        return mismatches.length
          ? { state: "mismatch", verified: false, mismatches, identity }
          : { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "media_upload") {
        const tasks = collectPublicationMediaTasks(input.content);
        const typeNames: Record<number, string> = { 1: "主图", 2: "细节图", 5: "方块图", 6: "色块图" };
        const taskLabel = (task: (typeof tasks)[number] | undefined) =>
          task ? `${task.colorValueId} · ${typeNames[task.imageType] ?? "图片"} 第 ${tasks.indexOf(task) + 1}/${tasks.length} 张` : "";
        const pending = tasks.find((task) => !staged.uploadedUrls.has(mediaUploadKey(task)));
        const label = taskLabel(pending);
        const urls = staged.uploadedUrls;
        const progress = (useLatestCompleted = false) => {
          const completedTasks = tasks.filter((task) => urls.has(mediaUploadKey(task)));
          const activeTask = useLatestCompleted
            ? (completedTasks[completedTasks.length - 1] ?? pending)
            : (pending ?? completedTasks[completedTasks.length - 1]);
          return {
            total: tasks.length,
            completed: completedTasks.length,
            current: taskLabel(activeTask),
            ...(activeTask?.sourceResourceId ? { resourceId: activeTask.sourceResourceId } : {}),
            receipts: Object.fromEntries([...urls].map(([key, url]) => [receiptId(key), url])),
          };
        };
        let uploaded;
        try {
          const envBatch = Number(process.env.SHEIN_OPENAPI_MEDIA_BATCH_SIZE);
          const requestedBatch =
            input.mediaBatchSize ?? (Number.isFinite(envBatch) && envBatch >= 1 ? envBatch : options.mediaBatchSize);
          const batchSize =
            typeof requestedBatch === "number" && Number.isFinite(requestedBatch) && requestedBatch >= 1
              ? Math.min(8, Math.trunc(requestedBatch))
              : 1;
          uploaded = await mediaOps.uploadPublicationMedia(
            credentials,
            staged,
            input.mediaReceipts !== undefined ? batchSize : 0,
            input.imageHashByKey,
            input.inlineMedia,
            Boolean(input.hadCacheProgress),
          );
        } catch (error) {
          const detail = error instanceof StoreRequestError ? error.message : "本地图片不可读或上传中断，请检查文件。";
          return {
            state: "mismatch",
            verified: false,
            mismatches: [`${label} · ${detail}`],
            mediaUpload: progress(),
            identity,
          };
        }
        const currentProgress = progress(true);
        if (currentProgress.completed < tasks.length) {
          return {
            state: "progressed",
            verified: false,
            reason: `已上传 ${currentProgress.completed}/${tasks.length} 张`,
            mediaUpload: currentProgress,
            identity,
          };
        }
        if (uploaded.mismatches.length) {
          return { state: "mismatch", verified: false, mismatches: uploaded.mismatches, identity };
        }
        return {
          state: "verified",
          verified: true,
          binding,
          identity,
          mediaUpload: currentProgress,
          ...(uploaded.firstListingPads.length ? { firstListingPads: uploaded.firstListingPads } : {}),
          ...(uploaded.firstListingGalleries.length
            ? { firstListingGalleries: uploaded.firstListingGalleries }
            : {}),
        };
      }
      if (input.step === "sku_verification" || input.step === "manual_review") {
        const { byId } = await loadCategoryTree(credentials, false);
        const node = byId.get(input.categoryId);
        if (!node || node.productTypeId === undefined) {
          return {
            state: "mismatch",
            verified: false,
            mismatches: [`category:${input.categoryId}`],
            identity,
          };
        }
        const built = buildSheinPublishPayload({
          categoryId: input.categoryId,
          productTypeId: node.productTypeId,
          content: input.content,
          uploadedUrls: staged.uploadedUrls,
          productCodeFallback: input.productCode,
        });
        return built.mismatches.length
          ? { state: "mismatch", verified: false, mismatches: built.mismatches, identity }
          : { state: "verified", verified: true, binding, identity };
      }
      if (input.step === "automatic_submission") {
        const observation = await executeStagedSubmission(credentials, staged);
        if (observation.state === "result_unknown" || observation.state === "not_found") {
          return {
            state: "result_unknown",
            verified: false,
            reason: observation.reason ?? "The submission result is unknown.",
            identity,
          };
        }
        return {
          state: observation.state,
          verified: true,
          ...(observation.platformProductId ? { platformProductId: observation.platformProductId } : {}),
          ...(observation.reason ? { reason: observation.reason } : {}),
          ...(observation.skcNames?.length ? { skcNames: observation.skcNames } : {}),
          identity,
        };
      }
      return {
        state: "result_unknown",
        verified: false,
        reason: `Unsupported OpenAPI publication step: ${input.step}`,
        identity,
      };
    },
    stagePublicationForm: async (
      credentials: SheinOpenApiStoreCredentials,
      input: {
        storeId: string;
        platformStoreId: string;
        attemptId: string;
        categoryId: string;
        content: unknown;
        revisionId?: string;
        productCode?: string;
      },
    ): Promise<BrowserActionResult> => {
      const staged: StagedOpenApiPublication = {
        openKeyId: credentials.openKeyId,
        attemptId: input.attemptId,
        categoryId: input.categoryId,
        content: input.content,
        revisionId: input.revisionId ?? "",
        productCode: input.productCode ?? "",
        uploadedUrls: new Map(),
        firstListingPads: [],
        firstListingGalleries: [],
      };
      const mismatches = [
        ...validatePublicationBasicInfo(input.content, input.productCode),
        ...validatePublicationVariants(input.content),
        ...validatePublicationSkus(input.content),
      ];
      const { byId } = await loadCategoryTree(credentials, false);
      const node = byId.get(input.categoryId);
      if (!node || node.productTypeId === undefined) {
        mismatches.push(`category:${input.categoryId}`);
      }
      if (mismatches.length) {
        return { state: "mismatch", verified: false, mismatches: [...new Set(mismatches)] };
      }
      const uploaded = await mediaOps.uploadPublicationMedia(credentials, staged);
      if (uploaded.mismatches.length) {
        return { state: "mismatch", verified: false, mismatches: uploaded.mismatches };
      }
      const built = buildSheinPublishPayload({
        categoryId: input.categoryId,
        productTypeId: node!.productTypeId!,
        content: input.content,
        uploadedUrls: staged.uploadedUrls,
        ...(input.productCode ? { productCodeFallback: input.productCode } : {}),
      });
      if (built.mismatches.length) {
        return { state: "mismatch", verified: false, mismatches: built.mismatches };
      }
      stagedPublications.set(input.attemptId, staged);
      return {
        state: "verified",
        verified: true,
        ...(uploaded.firstListingPads.length ? { firstListingPads: uploaded.firstListingPads } : {}),
        ...(uploaded.firstListingGalleries.length
          ? { firstListingGalleries: uploaded.firstListingGalleries }
          : {}),
      };
    },
    submitStagedPublication: async (
      credentials: SheinOpenApiStoreCredentials,
      input: { attemptId: string },
    ): Promise<PlatformPublicationObservation> => {
      const staged = stagedPublications.get(input.attemptId);
      if (!staged || staged.openKeyId !== credentials.openKeyId) {
        return {
          state: "result_unknown",
          reason: "The SHEIN OpenAPI publication form has not been staged for this attempt.",
        };
      }
      return await executeStagedSubmission(credentials, staged);
    },
  };
}
